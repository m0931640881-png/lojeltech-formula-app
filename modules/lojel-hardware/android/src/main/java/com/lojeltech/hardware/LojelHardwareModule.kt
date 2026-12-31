package com.lojeltech.hardware

import android.Manifest
import android.app.PendingIntent
import android.bluetooth.BluetoothAdapter
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.os.Build
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

class LojelHardwareModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LojelHardware")

    OnCreate { appContext.reactContext?.let { appContextRef = it.applicationContext } }
    OnDestroy { appContextRef = null }

    AsyncFunction("getPairedBluetoothDevices") {
      val context = context()
      requireBluetoothPermission(context)
      try {
        val adapter = BluetoothAdapter.getDefaultAdapter()
          ?: throw IllegalStateException("BLUETOOTH_UNAVAILABLE: this device has no Bluetooth adapter.")
        adapter.bondedDevices.map { device -> mapOf("name" to (device.name ?: ""), "address" to device.address) }
      } catch (e: SecurityException) {
        throw SecurityException("BLUETOOTH_PERMISSION_REQUIRED: grant Android Nearby devices / BLUETOOTH_CONNECT and retry; location is not required.", e)
      }
    }

    AsyncFunction("listUsbDevices") {
      val manager = context().getSystemService(Context.USB_SERVICE) as UsbManager
      manager.deviceList.values.map { usb -> usbDescription(manager, usb) }
    }

    AsyncFunction("requestUsbPermission") Coroutine { deviceId: Int ->
      requestUsbPermission(context(), deviceId)
    }

    AsyncFunction("send") Coroutine { options: Map<String, Any?> ->
      val target = parseTarget(options)
      val encoded = options["payload"] as? String ?: throw IllegalArgumentException("PAYLOAD_REQUIRED: provide raw bytes as Base64.")
      withContext(Dispatchers.IO) { PrinterEngine.sendBase64(context(), target, encoded).toMap() }
    }

    AsyncFunction("submitPrintJob") Coroutine { request: Map<String, Any?> ->
      val target = parseTarget(request)
      val profile = request["profile"] as? String ?: throw IllegalArgumentException("PRINT_PROFILE_REQUIRED")
      val text = request["text"] as? String ?: ""
      val fields = (request["labelFields"] as? Map<*, *>)?.entries?.associate { it.key.toString() to it.value.toString() }
      val lines = (request["lines"] as? List<*>)?.joinToString("\n") { it?.toString() ?: "" }
      val content = if (!lines.isNullOrBlank()) lines else text
      val width = (request["bitmapWidth"] as? Number)?.toInt() ?: 576
      withContext(Dispatchers.IO) {
        val sent = PrinterEngine.sendPrintJob(context(), profile, content, fields, target, width)
        mapOf("ok" to true, "sentBytes" to sent.sentBytes, "kind" to (request["kind"] ?: "recipe"), "status" to "data-sent", "note" to sent.note)
      }
    }

    AsyncFunction("startLanHost") Coroutine { ->
      val context = context()
      LojelLanHostService.start(context)
      delay(250)
      LojelLanHostService.status(context)
    }

    AsyncFunction("stopLanHost") {
      val context = context()
      LojelLanHostService.stop(context)
      LojelLanHostService.status(context)
    }

    AsyncFunction("getLanHostStatus") { LojelLanHostService.status(context()) }
  }

  private fun context(): Context = appContext.reactContext?.applicationContext
    ?: throw IllegalStateException("APP_CONTEXT_UNAVAILABLE: restart the Android app and retry.")

  private fun requireBluetoothPermission(context: Context) {
    if (Build.VERSION.SDK_INT >= 31 && context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
      throw SecurityException("BLUETOOTH_PERMISSION_REQUIRED: grant Android Nearby devices / BLUETOOTH_CONNECT first; location and BLE scan permissions are not required.")
    }
  }

  private fun usbDescription(manager: UsbManager, device: UsbDevice) = mapOf(
    "deviceId" to device.deviceId,
    "vendorId" to device.vendorId,
    "productId" to device.productId,
    "name" to (device.productName ?: device.deviceName),
    "hasPermission" to manager.hasPermission(device),
  )

  private suspend fun requestUsbPermission(context: Context, deviceId: Int): Boolean = suspendCancellableCoroutine { continuation ->
    val manager = context.getSystemService(Context.USB_SERVICE) as UsbManager
    val device = manager.deviceList.values.firstOrNull { it.deviceId == deviceId }
    if (device == null) { continuation.resume(false); return@suspendCancellableCoroutine }
    if (manager.hasPermission(device)) { continuation.resume(true); return@suspendCancellableCoroutine }
    val action = "${context.packageName}.LOJEL_USB_PERMISSION.$deviceId"
    val completed = AtomicBoolean(false)
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != action) return
        try { context.unregisterReceiver(this) } catch (_: Exception) {}
        if (completed.compareAndSet(false, true) && continuation.isActive) continuation.resume(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false))
      }
    }
    val filter = IntentFilter(action)
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED) else @Suppress("DEPRECATION") context.registerReceiver(receiver, filter)
    continuation.invokeOnCancellation {
      if (completed.compareAndSet(false, true)) try { context.unregisterReceiver(receiver) } catch (_: Exception) {}
    }
    val intent = Intent(action).setPackage(context.packageName)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
    try {
      val permissionIntent = PendingIntent.getBroadcast(context, deviceId, intent, flags)
      manager.requestPermission(device, permissionIntent)
    } catch (e: Exception) {
      if (completed.compareAndSet(false, true)) try { context.unregisterReceiver(receiver) } catch (_: Exception) {}
      if (continuation.isActive) continuation.resumeWith(Result.failure(IllegalStateException("USB_PERMISSION_REQUEST_FAILED: Android could not show the USB permission prompt. ${e.message ?: ""}", e)))
    }
  }

  private fun parseTarget(options: Map<String, Any?>): PrinterEngine.Target {
    val transport = options["transport"] as? String ?: throw IllegalArgumentException("TRANSPORT_REQUIRED: choose bluetooth, tcp, or usb.")
    return PrinterEngine.Target(
      transport = transport,
      address = options["address"] as? String,
      host = options["host"] as? String,
      port = (options["port"] as? Number)?.toInt() ?: 9100,
      deviceId = (options["deviceId"] as? Number)?.toInt(),
      timeoutMs = (options["timeoutMs"] as? Number)?.toInt() ?: 8000,
    )
  }

  private fun PrinterEngine.Result.toMap() = mapOf("sentBytes" to sentBytes, "note" to note)

  companion object {
    @Volatile internal var appContextRef: Context? = null
  }
}
