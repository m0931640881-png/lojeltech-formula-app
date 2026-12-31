# LOJELTECH 原料、配方與倉庫庫存管理 — 需求

## 產品與介面

- 使用 Webdev Mobile 固定 Expo／React Native／TypeScript 架構，支援 Expo Web 預覽並保留可 Prebuild 的 Android 原生結構；不得改成純網站。
- App 顯示名稱為「羅杰原料管理」，Android application ID 為 `com.lojeltech.material`，與「小助手」App 可並存安裝。
- 品牌採白／淺灰底與深墨綠；平板/桌面依寬度自動多欄，手機單欄，無手動版型切換。
- 提供 NEO、PVC、TPU、VAC、GET、NWF 加工類型；查詢含布種、厚度、顏色關鍵字、日期篩選、碼數/標準手數輸入、0.5 手級距無條件進位、0.5/1 手操作與原料/色料用量。
- 提供配方管理、庫存低量警示、入庫、盤點、領料扣帳、退料回補、列印工作、稽核、人員權限及四工作表 Excel `.xlsx` 匯入匯出與 CSV 備援。

## 本機資料與人員

- Android 上配方、原料、庫存及交易、列印工作、人員/權限與稽核記錄均須持久化在平板 SQLite；應用關閉/重開及裝置重開機後仍可讀取。
- 人員權限須由使用者明確選取並隨紀錄保存操作者；管理員初始 PIN 為 `8888`，首次使用後可在系統設定修改。
- Expo Web 預覽保留瀏覽器本機儲存 fallback；LAN 用戶端的資料來源為主機平板 API，不將瀏覽器快取當成權威資料庫。
- 範例配方：2026-12-30、TPU、曜良、尼龍布、厚度 0.02、透明(尚)、來布 2049Y、標準 1000Y；LJ685 75 KG、EWM85A11B 12.5 KG、PA 800 g、G666 600 g。

## 原生印表與區網主機

- USB Host、Bluetooth Classic SPP（已配對清單與手動 MAC）、TCP/IP raw socket（預設 9100）皆由獨立 Android Expo Module 實作，支援連線逾時、錯誤回報及資源清理。
- Android 12+ SPP 使用附近裝置/Bluetooth Connect 權限；不為讀取已配對清單要求定位權限，也不做不必要的 BLE 掃描。
- 配方單 80 mm ESC/POS 以繁中點陣 `GS v 0` 輸出以避開印表機中文字碼表差異，送紙後延遲 350 ms 再送切紙命令；適用性仍須依實際機型驗證。
- 標籤 100×150 mm 使用 TSPL `SIZE 100 mm, 150 mm` 與繁中文字元點陣 `BITMAP` 命令；TSPL/CPCL 或字型實際相容性依印表機型號而定。
- 平板由使用者啟動可停止的 Android 前景服務，顯示持續通知、區網 IP/連線狀態與 QR；同 Wi-Fi 用戶端可在瀏覽器操作，資料寫入主機 SQLite，列印工作一律送回主機平板執行。
- LAN host 只接受本機私網介面，需配對權杖授權，不將未授權主機資料或列印端點暴露於無認證區網。

## OCR 與 GitHub APK 流程

- 手寫單可由相機或相簿匯入，送出前縮至長邊 1280 px、JPEG 品質 0.75；結果映射加工類型、民國日期、規格、布種、客戶、顏色、材料/色料與手數，人工校對後才保存，不在平板載入大型離線模型。
- 系統設定提供 `LOJEL_OCR_API_KEY` 遮蔽輸入及儲存；Android 使用安全儲存，Web fallback 僅限瀏覽器本機。API Key 只在 OCR 請求中經 HTTPS 送至伺服器並直接轉交 Gemini/OpenAI 相容供應商，伺服器不得記錄金鑰。
- 在獨立 GitHub 倉庫 `lojeltech-formula-app` 的 `main` 分支配置 GitHub Actions；提交訊息含 `[build-apk]` 時執行 Expo Android Prebuild、release variant assemble、APK 簽章驗證與 artifact 上傳。借用小助手流程的觸發/建置模式，不重用小助手的 Android package ID 或專屬二進位功能。
- Webdev Mobile canonical repository 維持 Manus 管理；GitHub 為依使用者要求建立/同步的 APK 打包鏡像，不更改 Webdev canonical。

## 驗收與限制

- 軟體檢查須涵蓋 TypeScript、單元測試、Expo Web bundle、Android autolinking/Manifest、GitHub Actions APK build；依執行環境回報 Gradle/Kotlin 檢查是否實際完成。
- 真正的 USB/SPP/TCP 列印紙張品質、Android 12+ 權限互動、特定標籤紙設定、背景服務於目標平板的存活，以及相機 OCR 需使用指定型號平板/印表機現場驗證；不得把編譯或網路 write 成功說成已驗證出紙。
