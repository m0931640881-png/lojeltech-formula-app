package com.lojeltech.hardware

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.os.IBinder
import android.util.Log
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

class LojelLanHostService : Service() {
  @Volatile private var runningServer: ServerSocket? = null
  @Volatile private var worker: Thread? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    startForegroundCompat()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopServer()
      getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("running", false).apply()
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }
    startServerIfNeeded()
    return START_STICKY
  }

  override fun onDestroy() {
    stopServer()
    getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("running", false).apply()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun startForegroundCompat() {
    val notification = buildNotification("LAN host starting")
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
    } else startForeground(NOTIFICATION_ID, notification)
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= 26) {
      val manager = getSystemService(NotificationManager::class.java)
      manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, "LOJEL LAN Host", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shows when the user-started LOJEL local network host is active"
      })
    }
  }

  private fun buildNotification(text: String): Notification {
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val pending = launch?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
    return if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
      .setContentTitle("LOJEL local host")
      .setContentText(text)
      .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(pending).build()
    else @Suppress("DEPRECATION") Notification.Builder(this)
      .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
      .setContentTitle("LOJEL local host").setContentText(text).setOngoing(true).build()
  }

  private fun startServerIfNeeded() {
    if (worker?.isAlive == true) return
    val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val token = prefs.getString("token", null) ?: randomToken().also { prefs.edit().putString("token", it).apply() }
    worker = Thread {
      try {
        val server = ServerSocket(PORT, 32, java.net.InetAddress.getByName("0.0.0.0"))
        server.soTimeout = 1000
        runningServer = server
        prefs.edit().putBoolean("running", true).apply()
        val ipsText = privateIpv4s().joinToString(", ")
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(NOTIFICATION_ID, buildNotification(if (ipsText.isEmpty()) "Running · connect to private Wi-Fi" else "Running · $ipsText:$PORT"))
        while (!server.isClosed && !Thread.currentThread().isInterrupted) {
          try {
            val client = server.accept()
            client.soTimeout = REQUEST_TIMEOUT_MS
            client.tcpNoDelay = true
            clientPool.execute { handleClient(client, token) }
          } catch (_: SocketTimeoutException) { /* cancellation poll */ }
        }
      } catch (e: Exception) {
        Log.e(TAG, "LAN host failed: ${e.message}")
        auditError("service", "host-start-failed", e.message ?: "Server start failed")
      } finally {
        try { runningServer?.close() } catch (_: Exception) {}
        runningServer = null
        prefs.edit().putBoolean("running", false).apply()
      }
    }.apply { name = "LojelLanHost"; isDaemon = true; start() }
  }

  private fun stopServer() {
    try { runningServer?.close() } catch (_: Exception) {}
    worker?.interrupt()
    worker = null
  }

  private fun handleClient(socket: Socket, token: String) {
    socket.use { client ->
      try {
        if (!isPrivateAddress(client.inetAddress)) {
          auditError("lan", "non-private-client-rejected", client.inetAddress.hostAddress ?: "unknown")
          val denied = BufferedOutputStream(client.getOutputStream())
          respond(denied, 403, errorJson("PRIVATE_LAN_ONLY", "Only RFC1918 private IPv4 clients are accepted."), "application/json; charset=utf-8", null)
          return
        }
        val input = BufferedInputStream(client.getInputStream())
        val output = BufferedOutputStream(client.getOutputStream())
        val request = readRequest(input)
        val origin = request.headers["origin"]
        val corsOrigin = origin?.takeIf { isHttpsOrigin(it) }
        val path = request.path.substringBefore('?')
        if (request.method == "OPTIONS") {
          respond(output, 204, "", "text/plain", corsOrigin, preflight = true); return
        }
        if (path == "/api/health" && request.method == "GET") {
          respond(output, 200, JSONObject().put("ok", true).put("service", "lojel-lan").toString(), "application/json; charset=utf-8", corsOrigin); return
        }
        val auth = request.headers["authorization"]
        if (auth != "Bearer $token") {
          auditError("lan", "authentication-failed", "${request.method} $path from ${client.inetAddress.hostAddress}")
          respond(output, 401, errorJson("AUTH_REQUIRED", "Provide the active LAN bearer token in Authorization: Bearer <token>."), "application/json; charset=utf-8", corsOrigin); return
        }
        try {
          when {
            path == "/api/lojel/data" && request.method == "GET" -> respond(output, 200, LanDatabase(this).readData().toString(), "application/json; charset=utf-8", corsOrigin)
            path == "/api/lojel/data" && request.method == "PUT" -> {
              val payload = JSONObject(request.body.toString(Charsets.UTF_8))
              LanDatabase(this).writeData(payload)
              respond(output, 200, JSONObject().put("ok", true).put("data", LanDatabase(this).readData()).toString(), "application/json; charset=utf-8", corsOrigin)
            }
            path == "/api/lojel/print-jobs" && request.method == "POST" -> {
              val payload = JSONObject(request.body.toString(Charsets.UTF_8))
              val response = executePrintJob(payload)
              respond(output, if (response.optBoolean("ok")) 200 else 502, response.toString(), "application/json; charset=utf-8", corsOrigin)
            }
            path.startsWith("/api/") -> respond(output, 404, errorJson("NOT_FOUND", "Unknown LOJEL API endpoint or method."), "application/json; charset=utf-8", corsOrigin)
            else -> serveAsset(path, output, corsOrigin)
          }
        } catch (e: JSONException) {
          auditError("lan", "request-json-error", e.message ?: "Invalid JSON")
          respond(output, 400, errorJson("INVALID_JSON", "Request body must be valid JSON."), "application/json; charset=utf-8", corsOrigin)
        } catch (e: Exception) {
          auditError("lan", "request-failed", "${request.method} $path: ${e.message ?: e.javaClass.simpleName}")
          respond(output, 500, errorJson("REQUEST_FAILED", e.message ?: "Operation failed; see host audit log."), "application/json; charset=utf-8", corsOrigin)
        }
      } catch (e: Exception) {
        Log.w(TAG, "Rejected HTTP client: ${e.message}")
        auditError("lan", "http-parse-error", e.message ?: "Malformed request")
        try { val out = BufferedOutputStream(client.getOutputStream()); respond(out, 400, errorJson("BAD_REQUEST", e.message ?: "Malformed HTTP request."), "application/json; charset=utf-8", null) } catch (_: Exception) {}
      }
    }
  }

  private data class HttpRequest(val method: String, val path: String, val headers: Map<String, String>, val body: ByteArray)

  private fun readRequest(input: BufferedInputStream): HttpRequest {
    val requestLine = readLine(input, 4096)
    val parts = requestLine.split(' ')
    if (parts.size != 3 || !parts[2].startsWith("HTTP/1.")) throw IllegalArgumentException("Malformed HTTP request line.")
    val headers = linkedMapOf<String, String>()
    var total = 0
    while (true) {
      val line = readLine(input, 8192)
      total += line.length
      if (total > 32768) throw IllegalArgumentException("HTTP headers exceed 32 KB.")
      if (line.isEmpty()) break
      val colon = line.indexOf(':')
      if (colon <= 0) throw IllegalArgumentException("Malformed HTTP header.")
      headers[line.substring(0, colon).trim().lowercase(Locale.ROOT)] = line.substring(colon + 1).trim()
    }
    if (headers.containsKey("transfer-encoding")) throw IllegalArgumentException("Chunked HTTP requests are not supported; send Content-Length.")
    val length = headers["content-length"]?.toLongOrNull() ?: 0L
    if (length < 0 || length > MAX_BODY_BYTES) throw IllegalArgumentException("Request body limit is 1 MB.")
    val body = ByteArray(length.toInt())
    var offset = 0
    while (offset < body.size) {
      val count = input.read(body, offset, body.size - offset)
      if (count < 0) throw IllegalArgumentException("Truncated request body.")
      offset += count
    }
    return HttpRequest(parts[0].uppercase(Locale.ROOT), parts[1], headers, body)
  }

  private fun readLine(input: BufferedInputStream, limit: Int): String {
    val buffer = ByteArrayOutputStream()
    while (buffer.size() <= limit) {
      val b = input.read()
      if (b < 0) throw IllegalArgumentException("Unexpected end of HTTP request.")
      if (b == 10) break
      if (b != 13) buffer.write(b)
    }
    if (buffer.size() > limit) throw IllegalArgumentException("HTTP line exceeds $limit bytes.")
    return buffer.toString(Charsets.ISO_8859_1.name())
  }

  private fun respond(out: BufferedOutputStream, status: Int, body: String, contentType: String, origin: String?, preflight: Boolean = false) {
    val reason = when (status) { 200 -> "OK"; 204 -> "No Content"; 400 -> "Bad Request"; 401 -> "Unauthorized"; 404 -> "Not Found"; 405 -> "Method Not Allowed"; 413 -> "Payload Too Large"; 500 -> "Internal Server Error"; 502 -> "Bad Gateway"; else -> "OK" }
    val bytes = body.toByteArray(Charsets.UTF_8)
    val headers = StringBuilder("HTTP/1.1 $status $reason\r\nConnection: close\r\nContent-Length: ${bytes.size}\r\nContent-Type: $contentType\r\nX-Content-Type-Options: nosniff\r\n")
    if (origin != null) {
      headers.append("Access-Control-Allow-Origin: $origin\r\nVary: Origin\r\n")
      if (preflight) headers.append("Access-Control-Allow-Methods: GET, PUT, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Authorization, Content-Type\r\nAccess-Control-Max-Age: 300\r\n")
    }
    headers.append("\r\n")
    out.write(headers.toString().toByteArray(Charsets.US_ASCII)); out.write(bytes); out.flush()
  }

  private fun isHttpsOrigin(origin: String): Boolean = try {
    val uri = java.net.URI(origin)
    uri.scheme.equals("https", true) && !uri.host.isNullOrBlank() && uri.userInfo == null && uri.rawUserInfo == null
  } catch (_: Exception) { false }

  private fun serveAsset(requestPath: String, output: BufferedOutputStream, origin: String?) {
    val decoded = try { URLDecoder.decode(requestPath, "UTF-8") } catch (_: Exception) { "" }
    val relative = if (decoded == "/" || decoded.isBlank()) "index.html" else decoded.removePrefix("/")
    if (relative.contains("..") || relative.contains('\\') || relative.startsWith("/") || relative.contains('\u0000')) {
      respond(output, 404, guidancePage(), "text/html; charset=utf-8", origin); return
    }
    try {
      val bytes = assets.open("lojel-web/$relative").use { it.readBytes() }
      val mime = when (relative.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html; charset=utf-8"; "js" -> "text/javascript; charset=utf-8"; "css" -> "text/css; charset=utf-8"; "json" -> "application/json; charset=utf-8"; "svg" -> "image/svg+xml"; "png" -> "image/png"; "ico" -> "image/x-icon"; else -> "application/octet-stream"
      }
      val text = String(bytes, Charsets.ISO_8859_1)
      val isBinary = mime.startsWith("image/") || mime == "application/octet-stream"
      if (isBinary) respondBytes(output, 200, bytes, mime, origin) else respond(output, 200, String(bytes, Charsets.UTF_8), mime, origin)
    } catch (_: Exception) {
      respond(output, 200, guidancePage(), "text/html; charset=utf-8", origin)
    }
  }

  private fun respondBytes(out: BufferedOutputStream, status: Int, bytes: ByteArray, type: String, origin: String?) {
    val head = "HTTP/1.1 $status OK\r\nConnection: close\r\nContent-Length: ${bytes.size}\r\nContent-Type: $type\r\nX-Content-Type-Options: nosniff\r\n" + (origin?.let { "Access-Control-Allow-Origin: $it\r\nVary: Origin\r\n" } ?: "") + "\r\n"
    out.write(head.toByteArray(Charsets.US_ASCII)); out.write(bytes); out.flush()
  }

  private fun guidancePage() = "<!doctype html><meta charset=utf-8><title>LOJEL LAN</title><main><h1>LOJEL LAN 主機已啟動</h1><p>靜態介面尚未安裝。請使用授權的 LOJEL 用戶端呼叫 <code>/api/lojel/data</code>，或確認 assets/lojel-web 已包含前端檔案。</p></main>"

  private fun executePrintJob(body: JSONObject): JSONObject {
    val kind = body.optString("kind", "")
    val profile = body.optString("profile", "")
    if (kind !in listOf("recipe", "label")) throw IllegalArgumentException("kind must be recipe or label.")
    val text = body.optString("text", "")
    val linesArray = body.optJSONArray("lines")
    val lines = if (linesArray != null) (0 until linesArray.length()).map { linesArray.optString(it) }.joinToString("\n") else text
    val fieldsObj = body.optJSONObject("labelFields")
    val fields = fieldsObj?.let { obj -> obj.keys().asSequence().associateWith { obj.optString(it) } }
    val id = UUID.randomUUID().toString()
    val at = nowIso()
    val database = LanDatabase(this)
    return try {
      val target = PrinterEngine.Target(body.optString("transport", ""), body.optString("address").takeIf { it.isNotBlank() }, body.optString("host").takeIf { it.isNotBlank() }, body.optInt("port", 9100), if (body.has("deviceId")) body.optInt("deviceId") else null, body.optInt("timeoutMs", 8000))
      val result = PrinterEngine.sendPrintJob(this, profile, lines, fields, target, body.optInt("bitmapWidth", 576))
      val job = JSONObject().put("id", id).put("kind", kind).put("recipeId", body.optString("recipeId", ""))
        .put("recipeTitle", body.optString("recipeTitle", text.take(80))).put("hands", body.optDouble("hands", 0.0))
        .put("at", at).put("source", "lan").put("status", "data-sent").put("stockTransactionIds", JSONArray())
        .put("profile", profile).put("sentBytes", result.sentBytes).put("paperAcknowledged", false)
      database.recordPrintJob(id, job)
      JSONObject().put("ok", true).put("status", "data-sent").put("sentBytes", result.sentBytes).put("paperAcknowledged", false)
        .put("note", "Bytes were sent to the selected transport. This is not printer or paper-output acknowledgement.")
    } catch (e: Exception) {
      val job = JSONObject().put("id", id).put("kind", kind).put("recipeId", body.optString("recipeId", ""))
        .put("recipeTitle", body.optString("recipeTitle", text.take(80))).put("hands", body.optDouble("hands", 0.0))
        .put("at", at).put("source", "lan").put("status", "failed").put("stockTransactionIds", JSONArray())
      database.recordPrintJob(id, job)
      JSONObject().put("ok", false).put("status", "failed").put("error", e.message ?: "Print transport failed")
        .put("paperAcknowledged", false).put("note", "No paper-output acknowledgement is available.")
    }
  }

  private fun isPrivateAddress(address: java.net.InetAddress): Boolean {
    if (address !is Inet4Address || address.isLoopbackAddress || address.isLinkLocalAddress) return false
    val octets = address.address.map { it.toInt() and 0xff }
    return octets[0] == 10 || (octets[0] == 172 && octets[1] in 16..31) || (octets[0] == 192 && octets[1] == 168)
  }

  private fun privateIpv4s(): List<String> {
    val result = linkedSetOf<String>()
    try {
      val interfaces = NetworkInterface.getNetworkInterfaces()
      while (interfaces.hasMoreElements()) {
        val iface = interfaces.nextElement()
        if (!iface.isUp || iface.isLoopback || iface.isVirtual) continue
        val addresses = iface.inetAddresses
        while (addresses.hasMoreElements()) {
          val addr = addresses.nextElement()
          if (addr !is Inet4Address || addr.isLoopbackAddress || addr.isLinkLocalAddress) continue
          val octets = addr.address.map { it.toInt() and 0xff }
          if (octets[0] == 10 || (octets[0] == 172 && octets[1] in 16..31) || (octets[0] == 192 && octets[1] == 168)) result.add(addr.hostAddress ?: continue)
        }
      }
    } catch (e: Exception) { Log.w(TAG, "Could not enumerate LAN addresses: ${e.message}") }
    return result.toList()
  }

  private fun auditError(actor: String, action: String, detail: String) {
    try { LanDatabase(this).recordAudit(UUID.randomUUID().toString(), nowIso(), actor, action, detail.take(1000)) }
    catch (e: Exception) { Log.e(TAG, "Could not persist audit error: ${e.message}") }
  }

  private fun randomToken(): String {
    val bytes = ByteArray(24) // 192 bits of entropy
    SecureRandom().nextBytes(bytes)
    return android.util.Base64.encodeToString(bytes, android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING)
  }

  companion object {
    private const val TAG = "LojelLanHost"
    private const val PREFS = "lojel_lan_host"
    private const val CHANNEL_ID = "lojel_lan_host"
    private const val NOTIFICATION_ID = 8787
    private const val PORT = 8787
    private const val MAX_BODY_BYTES = 1024 * 1024
    private const val REQUEST_TIMEOUT_MS = 10000
    private const val ACTION_START = "com.lojeltech.hardware.START_LAN"
    private const val ACTION_STOP = "com.lojeltech.hardware.STOP_LAN"
    private val clientPool = Executors.newCachedThreadPool()

    fun start(context: Context) {
      val intent = Intent(context, LojelLanHostService::class.java).setAction(ACTION_START)
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
      } catch (e: Exception) {
        throw IllegalStateException("LAN_HOST_START_FAILED: user must start the host while the app is visible; ${e.message ?: "check connected-device foreground service permissions."}", e)
      }
    }

    fun stop(context: Context) {
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("running", false).apply()
      context.stopService(Intent(context, LojelLanHostService::class.java))
    }

    fun status(context: Context): Map<String, Any?> {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val running = prefs.getBoolean("running", false)
      val ips = if (running) privateAddresses(context) else emptyList()
      val token = if (running) prefs.getString("token", null) else null
      val base = ips.firstOrNull()?.let { "http://$it:$PORT/" }
      val qrUrl = if (base != null && token != null) "$base?token=$token" else null
      return mapOf("running" to running, "port" to PORT, "ips" to ips, "token" to token, "qrUrl" to qrUrl)
    }

    private fun privateAddresses(context: Context): List<String> {
      // Resolve using the same private interface filter as the service without relying on Android location APIs.
      val found = mutableListOf<String>()
      try {
        val interfaces = NetworkInterface.getNetworkInterfaces()
        while (interfaces.hasMoreElements()) {
          val iface = interfaces.nextElement(); if (!iface.isUp || iface.isLoopback || iface.isVirtual) continue
          val addresses = iface.inetAddresses
          while (addresses.hasMoreElements()) {
            val addr = addresses.nextElement(); if (addr !is Inet4Address || addr.isLoopbackAddress || addr.isLinkLocalAddress) continue
            val b = addr.address.map { it.toInt() and 255 }
            if (b[0] == 10 || (b[0] == 172 && b[1] in 16..31) || (b[0] == 192 && b[1] == 168)) found.add(addr.hostAddress ?: continue)
          }
        }
      } catch (_: Exception) {}
      return found.distinct()
    }
  }
}

/** SQLite adapter owned by this module. Entity tables store one complete AppData item per payload.
 * Table shape: recipes(id,payload), inventory(name,payload), stock_transactions(id,payload),
 * audit_log(id,payload), print_jobs(id,payload), app_meta(id,payload), staff_accounts(id,payload).
 */
private class LanDatabase(context: Context) : android.database.sqlite.SQLiteOpenHelper(context, "lojeltech.db", null, 1) {
  private val dbFile: java.io.File = context.getDatabasePath("lojeltech.db")
  init { dbFile.parentFile?.mkdirs(); createTables(writableDatabase) }
  override fun onCreate(db: SQLiteDatabase) = createTables(db)
  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) { createTables(db) }
  private fun createTables(db: SQLiteDatabase) {
    db.execSQL("CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
    db.execSQL("CREATE TABLE IF NOT EXISTS inventory (name TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
    db.execSQL("CREATE TABLE IF NOT EXISTS stock_transactions (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
    db.execSQL("CREATE TABLE IF NOT EXISTS audit_log (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
    db.execSQL("CREATE TABLE IF NOT EXISTS print_jobs (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
    db.execSQL("CREATE TABLE IF NOT EXISTS app_meta (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
    db.execSQL("CREATE TABLE IF NOT EXISTS staff_accounts (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
  }

  fun readData(): JSONObject {
    val db = readableDatabase
    val result = JSONObject().put("schemaVersion", 1)
      .put("recipes", readPayloads(db, "recipes"))
      .put("inventory", readPayloads(db, "inventory"))
      .put("transactions", readPayloads(db, "stock_transactions"))
      .put("audit", readPayloads(db, "audit_log"))
      .put("printJobs", readPayloads(db, "print_jobs"))
      .put("staff", readPayloads(db, "staff_accounts"))
    val meta = readPrimaryMeta(db)
    result.put("customTypes", meta.optJSONArray("customTypes") ?: JSONArray())
      .put("standardYards", meta.optJSONArray("standardYards") ?: JSONArray().put(700).put(800).put(1000).put(1300))
    return result
  }

  fun writeData(data: JSONObject) {
    val db = writableDatabase
    var failure: Exception? = null
    db.beginTransaction()
    try {
      replaceEntities(db, "recipes", data.optJSONArray("recipes"), "id")
      replaceEntities(db, "inventory", data.optJSONArray("inventory"), "name")
      replaceEntities(db, "stock_transactions", data.optJSONArray("transactions"), "id")
      replaceEntities(db, "audit_log", data.optJSONArray("audit"), "id")
      replaceEntities(db, "print_jobs", data.optJSONArray("printJobs"), "id")
      // Older AppData callers did not define staff. Preserve existing accounts if absent.
      if (data.has("staff") && !data.isNull("staff")) replaceEntities(db, "staff_accounts", data.optJSONArray("staff"), "id")
      val meta = readPrimaryMeta(db)
      if (data.has("customTypes") && !data.isNull("customTypes")) meta.put("customTypes", data.optJSONArray("customTypes") ?: JSONArray())
      if (data.has("standardYards") && !data.isNull("standardYards")) meta.put("standardYards", data.optJSONArray("standardYards") ?: JSONArray())
      // Preserve native printerSettings and any metadata introduced by newer app versions.
      if (data.has("printerSettings") && !data.isNull("printerSettings")) meta.put("printerSettings", data.opt("printerSettings"))
      putPrimaryMeta(db, meta)
      db.setTransactionSuccessful()
    } catch (e: Exception) {
      failure = e
    } finally { db.endTransaction() }
    failure?.let { e ->
      try { recordAudit(UUID.randomUUID().toString(), nowIso(), "lan", "data-write-failed", e.message ?: "SQLite write failed") } catch (_: Exception) {}
      throw e
    }
  }

  fun recordPrintJob(id: String, payload: JSONObject) {
    val db = writableDatabase
    var failure: Exception? = null
    db.beginTransaction()
    try { putPayload(db, "print_jobs", "id", id, payload); db.setTransactionSuccessful() }
    catch (e: Exception) { failure = e }
    finally { db.endTransaction() }
    failure?.let { e ->
      try { recordAudit(UUID.randomUUID().toString(), nowIso(), "lan", "print-job-db-write-failed", e.message ?: "DB error") } catch (_: Exception) {}
      throw e
    }
  }

  fun recordAudit(id: String, at: String, actor: String, action: String, detail: String) {
    val db = writableDatabase
    db.beginTransaction()
    try { insertAudit(db, id, at, actor, action, detail); db.setTransactionSuccessful() } finally { db.endTransaction() }
  }

  private fun readPayloads(db: SQLiteDatabase, table: String): JSONArray {
    val out = JSONArray()
    db.rawQuery("SELECT payload FROM $table ORDER BY rowid", null).use { cursor ->
      while (cursor.moveToNext()) try { out.put(JSONObject(cursor.getString(0))) } catch (_: Exception) { /* skip corrupt entity */ }
    }
    return out
  }

  private fun replaceEntities(db: SQLiteDatabase, table: String, array: JSONArray?, key: String) {
    val values = array ?: JSONArray()
    db.delete(table, null, null)
    for (i in 0 until values.length()) {
      val item = values.optJSONObject(i) ?: throw IllegalArgumentException("$table[$i] must be an object.")
      val id = item.optString(key, "").takeIf { it.isNotBlank() } ?: if (table == "inventory") item.optString("name", "") else ""
      if (id.isBlank()) throw IllegalArgumentException("$table[$i] requires '$key'.")
      putPayload(db, table, key, id, item)
    }
  }

  private fun putPayload(db: SQLiteDatabase, table: String, key: String, id: String, payload: JSONObject) {
    val cv = android.content.ContentValues().apply { put(key, id); put("payload", payload.toString()) }
    db.insertWithOnConflict(table, null, cv, SQLiteDatabase.CONFLICT_REPLACE)
  }

  private fun readPrimaryMeta(db: SQLiteDatabase): JSONObject {
    db.rawQuery("SELECT payload FROM app_meta WHERE id = 'primary'", null).use { cursor ->
      if (cursor.moveToFirst()) return try { JSONObject(cursor.getString(0)) } catch (_: Exception) { JSONObject() }
    }
    return JSONObject()
  }

  private fun putPrimaryMeta(db: SQLiteDatabase, payload: JSONObject) {
    val cv = android.content.ContentValues().apply { put("id", "primary"); put("payload", payload.toString()) }
    db.insertWithOnConflict("app_meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
  }

  private fun insertAudit(db: SQLiteDatabase, id: String, at: String, actor: String, action: String, detail: String) {
    val entry = JSONObject().put("id", id).put("at", at).put("actor", actor).put("source", "lan").put("action", action).put("detail", detail.take(1000))
    putPayload(db, "audit_log", "id", id, entry)
  }
}

private fun nowIso(): String = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date())
private fun errorJson(code: String, message: String) = JSONObject().put("ok", false).put("error", JSONObject().put("code", code).put("message", message)).toString()
