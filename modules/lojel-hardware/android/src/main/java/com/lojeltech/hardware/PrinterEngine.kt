package com.lojeltech.hardware

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import android.os.Build
import android.util.Base64
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothSocket

internal object PrinterEngine {
  private const val MAX_BYTES = 4 * 1024 * 1024
  private val sppUuid: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
  private val ioPool = Executors.newCachedThreadPool()

  data class Target(val transport: String, val address: String? = null, val host: String? = null,
                    val port: Int = 9100, val deviceId: Int? = null, val timeoutMs: Int = 8000)
  data class Result(val sentBytes: Int, val note: String = "Bytes were handed to the transport; paper output is not confirmed.")

  fun sendBase64(context: Context, target: Target, encoded: String): Result {
    val maxEncoded = ((MAX_BYTES + 2) / 3) * 4
    require(encoded.length <= maxEncoded) { "PAYLOAD_TOO_LARGE: payload exceeds 4 MB." }
    val bytes = try { Base64.decode(encoded, Base64.DEFAULT) } catch (e: Exception) {
      throw IllegalArgumentException("INVALID_BASE64: payload must be Base64-encoded raw bytes.", e)
    }
    require(bytes.isNotEmpty() && bytes.size <= MAX_BYTES) { "PAYLOAD_TOO_LARGE: payload must be 1 byte to 4 MB." }
    return send(context, target, bytes)
  }

  fun send(context: Context, target: Target, bytes: ByteArray): Result {
    require(bytes.isNotEmpty() && bytes.size <= MAX_BYTES) { "PAYLOAD_TOO_LARGE: payload must be 1 byte to 4 MB." }
    require(target.timeoutMs in 500..60000) { "INVALID_TIMEOUT: timeoutMs must be between 500 and 60000." }
    val activeClose = java.util.concurrent.atomic.AtomicReference<(() -> Unit)?>(null)
    val future = ioPool.submit(Callable {
      when (target.transport.lowercase()) {
        "bluetooth" -> sendBluetooth(context, target, bytes, activeClose)
        "tcp" -> sendTcp(target, bytes, activeClose)
        "usb" -> sendUsb(context, target, bytes, activeClose)
        else -> throw IllegalArgumentException("UNSUPPORTED_TRANSPORT: use bluetooth, tcp, or usb.")
      }
    })
    try {
      return future.get(target.timeoutMs.toLong(), TimeUnit.MILLISECONDS)
    } catch (e: TimeoutException) {
      activeClose.get()?.invoke()
      future.cancel(true)
      throw IllegalStateException("WRITE_TIMEOUT: transport did not finish within ${target.timeoutMs} ms; connection was closed.", e)
    } catch (e: java.util.concurrent.ExecutionException) {
      val cause = e.cause ?: e
      if (cause is RuntimeException) throw cause
      throw IllegalStateException("TRANSPORT_ERROR: ${cause.message ?: "I/O failed"}", cause)
    } finally {
      activeClose.get()?.invoke()
    }
  }

  private fun requireBluetoothPermission(context: Context) {
    if (Build.VERSION.SDK_INT >= 31 && context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
      throw SecurityException("BLUETOOTH_PERMISSION_REQUIRED: grant Nearby devices / BLUETOOTH_CONNECT in Android app permissions; location is not required.")
    }
  }

  private fun sendBluetooth(context: Context, target: Target, bytes: ByteArray, closer: java.util.concurrent.atomic.AtomicReference<(() -> Unit)?>): Result {
    requireBluetoothPermission(context)
    val mac = target.address?.trim()?.uppercase() ?: throw IllegalArgumentException("BLUETOOTH_ADDRESS_REQUIRED: choose a paired SPP device or provide its MAC address.")
    require(mac.matches(Regex("^[0-9A-F]{2}(:[0-9A-F]{2}){5}$"))) { "INVALID_BLUETOOTH_ADDRESS: expected a paired device MAC address." }
    val adapter = BluetoothAdapter.getDefaultAdapter() ?: throw IllegalStateException("BLUETOOTH_UNAVAILABLE: this device has no Bluetooth adapter.")
    if (!adapter.isEnabled) throw IllegalStateException("BLUETOOTH_DISABLED: enable Bluetooth and retry.")
    val device: BluetoothDevice = try { adapter.getRemoteDevice(mac) } catch (e: Exception) {
      throw IllegalArgumentException("INVALID_BLUETOOTH_ADDRESS: $mac", e)
    }
    val socket = device.createRfcommSocketToServiceRecord(sppUuid)
    closer.set { try { socket.close() } catch (_: Exception) {} }
    try {
      socket.connect()
      writeAndFlush(socket.outputStream, bytes)
      return Result(bytes.size)
    } catch (e: SecurityException) {
      throw SecurityException("BLUETOOTH_PERMISSION_REQUIRED: grant BLUETOOTH_CONNECT and retry.", e)
    } catch (e: Exception) {
      throw IllegalStateException("SPP_CONNECT_OR_WRITE_FAILED: confirm the paired printer supports Bluetooth Classic SPP (UUID 00001101-0000-1000-8000-00805F9B34FB), is powered on, and is not connected elsewhere. ${e.message ?: ""}", e)
    } finally { try { socket.close() } catch (_: Exception) {} }
  }

  private fun isPrivateIpv4(host: String): Boolean {
    val ip = try { InetAddress.getByName(host) } catch (_: Exception) { return false }
    if (ip !is Inet4Address || ip.hostAddress != host) return false
    val b = ip.address.map { it.toInt() and 0xff }
    return b[0] == 10 || (b[0] == 172 && b[1] in 16..31) || (b[0] == 192 && b[1] == 168)
  }

  private fun sendTcp(target: Target, bytes: ByteArray, closer: java.util.concurrent.atomic.AtomicReference<(() -> Unit)?>): Result {
    val host = target.host ?: throw IllegalArgumentException("TCP_HOST_REQUIRED: enter printer IPv4 address.")
    require(isPrivateIpv4(host)) { "TCP_PRIVATE_IPV4_ONLY: host must be a literal RFC1918 IPv4 address (10/8, 172.16/12, or 192.168/16)." }
    require(target.port in 1..65535) { "INVALID_PORT: port must be between 1 and 65535." }
    val socket = Socket()
    closer.set { try { socket.close() } catch (_: Exception) {} }
    try {
      socket.tcpNoDelay = true
      socket.connect(InetSocketAddress(host, target.port), target.timeoutMs)
      writeAndFlush(socket.getOutputStream(), bytes)
      return Result(bytes.size)
    } catch (e: Exception) {
      throw IllegalStateException("TCP_CONNECT_OR_WRITE_FAILED: verify the private LAN address, port ${target.port}, printer availability, and firewall. ${e.message ?: ""}", e)
    } finally { try { socket.close() } catch (_: Exception) {} }
  }

  private fun writeAndFlush(out: OutputStream, bytes: ByteArray) {
    var offset = 0
    while (offset < bytes.size) {
      val end = minOf(offset + 16 * 1024, bytes.size)
      out.write(bytes, offset, end - offset)
      offset = end
    }
    out.flush()
  }

  private fun sendUsb(context: Context, target: Target, bytes: ByteArray, closer: java.util.concurrent.atomic.AtomicReference<(() -> Unit)?>): Result {
    val manager = context.getSystemService(Context.USB_SERVICE) as UsbManager
    val id = target.deviceId ?: throw IllegalArgumentException("USB_DEVICE_REQUIRED: choose a USB Host device.")
    val device = manager.deviceList.values.firstOrNull { it.deviceId == id }
      ?: throw IllegalArgumentException("USB_DEVICE_NOT_FOUND: reconnect the USB printer and enumerate devices again.")
    if (!manager.hasPermission(device)) throw SecurityException("USB_PERMISSION_REQUIRED: request permission for this USB device first.")
    var connection: UsbDeviceConnection? = null
    try {
      connection = manager.openDevice(device) ?: throw IllegalStateException("USB_OPEN_FAILED: Android could not open the selected USB device.")
      val openedConnection = connection
      closer.set { try { openedConnection?.close() } catch (_: Exception) {} }
      val selected = findBulkOut(device) ?: throw IllegalArgumentException("USB_BULK_OUT_NOT_FOUND: device exposes no USB Bulk OUT endpoint.")
      val (intf, endpoint) = selected
      if (!connection.claimInterface(intf, true)) throw IllegalStateException("USB_CLAIM_FAILED: interface is busy; close the other printer app and retry.")
      try {
        var offset = 0
        while (offset < bytes.size) {
          val length = minOf(16 * 1024, bytes.size - offset)
          val sent = connection.bulkTransfer(endpoint, bytes, offset, length, target.timeoutMs.coerceIn(500, 60000))
          if (sent <= 0) throw IllegalStateException("USB_WRITE_FAILED: Bulk OUT transfer returned $sent bytes.")
          offset += sent
        }
      } finally { connection.releaseInterface(intf) }
      return Result(bytes.size)
    } catch (e: SecurityException) { throw e }
    catch (e: Exception) { throw IllegalStateException("USB_TRANSFER_FAILED: ${e.message ?: "check USB permission, cable, and Bulk OUT support."}", e) }
    finally { try { connection?.close() } catch (_: Exception) {} }
  }

  private fun findBulkOut(device: UsbDevice): Pair<android.hardware.usb.UsbInterface, android.hardware.usb.UsbEndpoint>? {
    for (i in 0 until device.interfaceCount) {
      val intf = device.getInterface(i)
      for (e in 0 until intf.endpointCount) {
        val endpoint = intf.getEndpoint(e)
        if (endpoint.type == UsbConstants.USB_ENDPOINT_XFER_BULK && endpoint.direction == UsbConstants.USB_DIR_OUT) return intf to endpoint
      }
    }
    return null
  }

  fun rasterText(text: String, widthDots: Int = 576, fontSize: Float = 28f): Raster {
    require(widthDots in 64..832 && widthDots % 8 == 0) { "BITMAP_WIDTH_INVALID: width must be 64..832 dots and divisible by 8." }
    val lines = text.split('\n')
    val lineHeight = (fontSize * 1.45f).toInt().coerceAtLeast(24)
    val height = (lines.size * lineHeight + 12).coerceAtMost(4096)
    val bitmap = Bitmap.createBitmap(widthDots, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(Color.WHITE)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.BLACK
      textSize = fontSize
      typeface = Typeface.create("sans-serif", Typeface.NORMAL) // Android's bundled Noto CJK fallback where available.
      isSubpixelText = false
    }
    lines.forEachIndexed { index, line ->
      val y = 6f + index * lineHeight + fontSize
      val fitted = trimToWidth(line, paint, widthDots - 12f)
      canvas.drawText(fitted, 6f, y, paint)
    }
    val widthBytes = widthDots / 8
    val packed = ByteArray(widthBytes * height)
    val row = IntArray(widthDots)
    for (y in 0 until height) {
      bitmap.getPixels(row, 0, widthDots, 0, y, widthDots, 1)
      for (x in 0 until widthDots) {
        if (Color.red(row[x]) < 160) packed[y * widthBytes + x / 8] = (packed[y * widthBytes + x / 8].toInt() or (0x80 shr (x % 8))).toByte()
      }
    }
    bitmap.recycle()
    return Raster(widthBytes, height, packed)
  }

  private fun trimToWidth(text: String, paint: Paint, maxWidth: Float): String {
    if (paint.measureText(text) <= maxWidth) return text
    var end = text.length
    while (end > 0 && paint.measureText(text, 0, end) > maxWidth) end--
    return text.substring(0, end)
  }

  data class Raster(val widthBytes: Int, val height: Int, val data: ByteArray)

  fun makeTsplLabel(text: String, widthDots: Int = 576): ByteArray {
    val raster = rasterText(text, widthDots, 30f)
    val prefix = "SIZE 100 mm, 150 mm\r\nGAP 3 mm,0 mm\r\nCLS\r\nBITMAP 0,0,${raster.widthBytes},${raster.height},0,".toByteArray(Charsets.US_ASCII)
    val suffix = "\r\nPRINT 1,1\r\n".toByteArray(Charsets.US_ASCII)
    return prefix + raster.data + suffix
  }

  fun makeEscPos80mm(text: String, widthDots: Int = 576): ByteArray {
    val raster = rasterText(text, widthDots, 28f)
    val header = byteArrayOf(0x1d, 0x76, 0x30, 0x00,
      (raster.widthBytes and 0xff).toByte(), ((raster.widthBytes shr 8) and 0xff).toByte(),
      (raster.height and 0xff).toByte(), ((raster.height shr 8) and 0xff).toByte())
    val feedAndCut = byteArrayOf(0x1b, 0x64, 0x03) // feed; caller waits 350ms before cut
    val cut = byteArrayOf(0x1d, 0x56, 0x00)
    return byteArrayOf(0x1b, 0x40) + header + raster.data + feedAndCut + cut
  }

  fun sendPrintJob(context: Context, profile: String, text: String, fields: Map<String, String>?, target: Target, widthDots: Int = 576): Result {
    val printable = if (fields.isNullOrEmpty()) text else (listOf(text).filter { it.isNotEmpty() } + fields.entries.map { "${it.key}: ${it.value}" }).joinToString("\n")
    val bytes = when (profile) {
      "tspl-label" -> makeTsplLabel(printable, widthDots)
      "escpos-80mm" -> makeEscPos80mm(printable, widthDots)
      else -> throw IllegalArgumentException("UNKNOWN_PRINT_PROFILE: use tspl-label or escpos-80mm.")
    }
    if (profile == "escpos-80mm") {
      // Send receipt body/feed, pause, then cut. Data write still does not prove paper output.
      val raster = rasterText(printable, widthDots, 28f)
      val header = byteArrayOf(0x1d,0x76,0x30,0x00,(raster.widthBytes and 255).toByte(),(raster.widthBytes shr 8).toByte(),(raster.height and 255).toByte(),(raster.height shr 8).toByte())
      val first = byteArrayOf(0x1b,0x40) + header + raster.data + byteArrayOf(0x1b,0x64,0x03)
      val result = send(context, target, first)
      Thread.sleep(350)
      val cut = send(context, target, byteArrayOf(0x1d,0x56,0x00))
      return Result(result.sentBytes + cut.sentBytes)
    }
    return send(context, target, bytes)
  }
}
