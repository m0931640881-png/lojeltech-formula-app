import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const WEB_PREFIX = "lojeltech:secure:";

export async function readSecureSetting(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    if (typeof window === "undefined") return null;
    return window.localStorage.getItem(`${WEB_PREFIX}${key}`);
  }
  return SecureStore.getItemAsync(key);
}

export async function writeSecureSetting(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof window === "undefined") throw new Error("瀏覽器儲存空間尚未就緒。");
    window.localStorage.setItem(`${WEB_PREFIX}${key}`, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

export async function deleteSecureSetting(key: string): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof window !== "undefined") window.localStorage.removeItem(`${WEB_PREFIX}${key}`);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}
