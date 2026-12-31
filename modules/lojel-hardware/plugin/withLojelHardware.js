const { withAndroidManifest } = require('@expo/config-plugins');

const ANDROID = 'http://schemas.android.com/apk/res/android';
const addPermission = (manifest, name, maxSdk) => {
  manifest['uses-permission'] ||= [];
  const found = manifest['uses-permission'].find((p) => p.$?.['android:name'] === name);
  if (found) {
    if (maxSdk) found.$['android:maxSdkVersion'] = String(maxSdk);
    return;
  }
  const attrs = { 'android:name': name };
  if (maxSdk) attrs['android:maxSdkVersion'] = String(maxSdk);
  manifest['uses-permission'].push({ $: attrs });
};

module.exports = function withLojelHardware(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    [
      ['android.permission.BLUETOOTH', 30],
      ['android.permission.BLUETOOTH_ADMIN', 30],
      ['android.permission.BLUETOOTH_CONNECT'],
      ['android.permission.INTERNET'],
      ['android.permission.ACCESS_NETWORK_STATE'],
      ['android.permission.CHANGE_WIFI_STATE'],
      ['android.permission.FOREGROUND_SERVICE'],
      ['android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE'],
    ].forEach(([name, max]) => addPermission(manifest, name, max));

    manifest['uses-feature'] ||= [];
    if (!manifest['uses-feature'].some((f) => f.$?.['android:name'] === 'android.hardware.usb.host')) {
      manifest['uses-feature'].push({ $: { 'android:name': 'android.hardware.usb.host', 'android:required': 'false' } });
    }
    manifest.application ||= [{}];
    const app = manifest.application[0];
    app.service ||= [];
    const serviceName = 'com.lojeltech.hardware.LojelLanHostService';
    let service = app.service.find((s) => s.$?.['android:name'] === serviceName);
    if (!service) { service = { $: { 'android:name': serviceName } }; app.service.push(service); }
    Object.assign(service.$, {
      'android:exported': 'false',
      'android:foregroundServiceType': 'connectedDevice',
    });
    return config;
  });
};
