# 雙語課堂｜Udemy、YouTube、Apple TV 雙語字幕與網頁翻譯

雙語課堂是一款開源 Chrome 擴充功能，將 Udemy、YouTube（含 Shorts）和 Apple TV 網頁版的英文字幕翻成繁體中文，可同時顯示英文原文。設定介面與文件都使用繁體中文及臺灣常見用語。

[下載安裝 ZIP](https://github.com/brian-hsu/udemy-sub/releases) · [安裝教學](#安裝) · [回報翻譯或相容性問題](https://github.com/brian-hsu/udemy-sub/issues/new)

- **繁體中文字幕**。可顯示英文與繁中雙字幕，或只顯示繁中。每個網站可分別調整翻譯來源、字級、顏色和字幕位置。
- **提前翻譯字幕**。取得英文字幕時間軸時，會依播放位置準備後續字幕。播放器只提供畫面字幕時，會逐句翻譯。
- **匯出 Udemy 課程字幕**（1.0.0 起）。將整門課可取得的英文字幕合併為 TXT，或連結 Google 帳戶後一鍵上傳至 Gemini Notebook。
- **匯出 YouTube 影片字幕**。將目前影片的英文字幕整理成附時間標記的 TXT，或上傳至你選擇的 Gemini Notebook 筆記本。
- **繁體中文網頁翻譯**。按 **Alt+Q** 開關整頁翻譯，或按住 **Ctrl**，把滑鼠移到想翻譯的文字上。
- **可選擇本機字幕翻譯**。支援的桌面版 Chrome 下載英翻繁中模型後，可在裝置上翻譯字幕。

![模擬課程畫面：上方為英文原文字幕，下方為黃色繁體中文字幕。](demo/bilingual-subtitles.png)

## 安裝

尚未上架 Chrome 線上應用程式商店，請依下列步驟手動安裝。各功能的需求如下：

| 功能 | 需求 |
| --- | --- |
| 字幕翻譯、網頁翻譯 | 桌面版 Chrome 111 以上 |
| Chrome 本機翻譯 | 支援 [Translator API](https://developer.chrome.com/docs/ai/translator-api) 的桌面版 Chrome |
| 課程字幕匯出 | 可觀看該課程的 Udemy 帳戶；一鍵上傳另需個人 Google 帳戶 |
| YouTube 影片字幕匯出 | 有英文字幕（含自動產生字幕）的影片；上傳另需個人 Google 帳戶 |
| ChatGPT 訂閱翻譯 | Linux 或 macOS、Node.js 22 以上、符合資格的 ChatGPT 訂閱 |

1. 到 [GitHub Releases](https://github.com/brian-hsu/udemy-sub/releases) 下載 `udemy-dual-subtitles-<版本>.zip`（不是 `Source code`）並解壓縮。若要從原始碼安裝，請下載或複製這個儲存庫。
2. 開啟 `chrome://extensions`，啟用「開發人員模式」，按「載入未封裝項目」。
3. 選擇直接包含 `manifest.json` 的資料夾。從原始碼安裝時，選擇 `extension` 資料夾。
4. 在 Chrome 工具列的拼圖選單釘選「雙語課堂」。重新整理已開啟的影片或網頁。

**從 0.10.1 或更早版本升級**：1.0.0 起擴充功能 ID 固定為 `nechhkffmicnoombhcghblgfebbpjpdp`，Chrome 會把新版視為另一個擴充功能。請先在 `chrome://extensions` 移除舊版再載入新版，並重新設定字幕偏好。使用 ChatGPT 訂閱翻譯時，要重新執行本機助手安裝程式。

Chrome 有載入未封裝擴充功能的圖文說明。[Chrome 官方安裝說明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## 使用方式

**影片字幕**。在播放器的 CC 選單選擇「英文」或「英文（自動產生）」，再開啟擴充功能面板確認雙語字幕已啟用。YouTube 與 Shorts 第一次使用時需要開啟 YouTube 雙語字幕。在「顯示語言」可選擇「英文 ＋ 繁體中文」或「僅繁體中文」。等待譯文或翻譯失敗時仍會顯示英文。

**Apple TV 網頁版**。在桌面版 Chrome 開啟 [tv.apple.com](https://tv.apple.com/)，播放影片並在播放器的字幕選單選擇英文或英文（CC／SDH）。第一次使用時，從擴充功能面板開啟「Apple TV 雙語字幕」。將「字幕位置」拉到最左可貼齊播放器底部；全螢幕時，下方黑邊夠高就能把雙字幕放到影片畫面之外。繁中是由選定的翻譯來源產生，不是 Apple 提供的繁中字幕。不適用於 Apple TV app 或機上盒。

**Udemy 字幕位置**。在播放器的「字幕 → 字幕設定」開啟「在影片下顯示」，英語與繁體中文字幕就會一起移到影片下方；關閉後會一起回到影片內。不需要另外調整擴充功能。

**YouTube 字幕位置**。在一般影片頁按播放器 CC 旁的字幕箭頭圖示，即可在播放器內和影片下方切換。圖示變成黃色時，字幕顯示在影片下方、標題上方，不會在影片內重複顯示。位置會記住；進入全螢幕時暫時改在播放器內顯示。

**整頁翻譯**。在一般 HTTP 或 HTTPS 網頁按 **Alt+Q**，或在工具列面板開啟「翻譯網頁」。譯文會顯示在原文下方，優先處理目前畫面。拉動「整頁譯文字體大小」可立即調整譯文（12–32 px），不影響原文、懸停翻譯或影片字幕。再按一次或關閉開關即可收起譯文。快捷鍵可在 `chrome://extensions/shortcuts` 修改。

**Ctrl 懸停翻譯**。按住 **Ctrl** 並把游標移到文字上，放開 **Ctrl** 即可收起譯文。支援雙語字幕的網站可直接使用，其他網頁先在該分頁開啟一次擴充功能面板。面板有獨立的懸停翻譯開關。

### 匯出 Udemy 課程字幕至 Gemini Notebook（1.0.0 起）

在 Udemy 開啟課程的影片單元，按工具列的「雙語課堂」，在「課程字幕匯出」按「匯出／上傳」，並保持原來的課程分頁開啟。匯出頁可「下載 TXT」，或連結個人 Google 帳戶後「一鍵上傳至 Gemini Notebook」，預設每個影片單元建立一個來源。匯出的是英文原文，不含譯文或影片。

一鍵上傳使用公開預覽的 Gemini Notebook API，不支援 Google Workspace 帳戶，並有上傳速率與來源數量限制。上傳方式、限制、權杖保存與錯誤處理見[課程字幕匯出說明](docs/course-export.md)。

### 匯出 YouTube 影片字幕至 Gemini Notebook

在 YouTube 一般影片的播放控制列按紫色的筆記本加號圖示（「加入 Gemini Notebook」），確認要加入的筆記本後按「匯入英文字幕」。第一次使用請先按「連結 Google 帳戶」，登入後選擇筆記本並按「儲存選擇」。下次匯入會沿用這個筆記本。

要下載 TXT，或從 Shorts 匯出，請按瀏覽器工具列的「雙語課堂」，在「影片字幕匯出」按「匯出／上傳」，並保持原來的影片分頁開啟。每部影片建立一個來源，下次會預先選好上次使用的筆記本。

在 YouTube 搜尋結果頁，每部影片下方有「⇪ 匯入筆記本」按鈕，按一下就會把字幕加入上次選擇的筆記本；右下角的面板可切換筆記本。第一次使用時，面板會引導你連結 Google 帳戶並選擇筆記本。詳見[課程字幕匯出說明](docs/course-export.md#youtube-影片字幕)。

## 選擇字幕翻譯來源

| 來源 | 使用方式 |
| --- | --- |
| Google 翻譯（GTX） | 預設雲端字幕來源。 |
| Google 翻譯（Chrome 字典介面） | Google 的另一個雲端介面，可手動切換。 |
| Microsoft 翻譯（Edge） | 將英文字幕翻成繁體中文（`zh-Hant`）。 |
| MyMemory | 翻譯記憶庫與機器翻譯，有每日免費額度。 |
| Chrome 本機翻譯 | 在支援 Translator API 的桌面版 Chrome，先開啟支援雙語字幕的影片，再從擴充功能選「Chrome 本機翻譯」並按「下載模型」。首次在該網站使用時，即使 Chrome 已下載模型，也可能需要按一次來啟用。 |
| ChatGPT 訂閱翻譯 | 使用者授權後，以符合資格的 ChatGPT 訂閱用量翻譯字幕。需要本機助手。 |

雲端字幕來源與網頁翻譯都免填 API 金鑰。整頁與懸停翻譯固定使用 Google 翻譯。雲端服務可能限流或變更介面。想在裝置上翻譯字幕，可選擇 Chrome 本機翻譯。[Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api) · [隱私權與權限](PRIVACY.md)

### 啟用 ChatGPT 訂閱翻譯

在 Linux 或 macOS 安裝 Node.js 22 以上。從專案根目錄執行以下指令。

```bash
node extension/native/install.mjs
```

從 ZIP 安裝時，在含有 `manifest.json` 的目錄執行 `node native/install.mjs`。安裝程式會記錄擴充功能資料夾的位置，之後若搬移或刪除這個資料夾，要在新位置重新執行。

安裝程式預設登錄到 Google Chrome 的設定目錄。若使用 Chromium 等設定目錄不同的瀏覽器，請在指令尾端加上擴充功能 ID 與該瀏覽器的設定目錄，例如 Linux 的 Chromium：

```bash
node extension/native/install.mjs nechhkffmicnoombhcghblgfebbpjpdp ~/.config/chromium
```

重新載入擴充功能並重新整理影片頁，選擇「ChatGPT 訂閱翻譯」，按 **Continue with ChatGPT**，允許本機助手通訊並在 ChatGPT 完成授權。面板會顯示模型和用量狀態。用量達上限時，新請求會暫停，額度恢復後可按「恢復翻譯」。這是選用的預覽功能，只適用於符合資格且已授權的 ChatGPT 帳號；不影響其他翻譯來源。[OpenAI 官方說明](https://developers.openai.com/siwc/token-sharing-open-source) · [ChatGPT 用量設定](https://chatgpt.com/settings/usage)

## 疑難排解

| 情況 | 處理方式 |
| --- | --- |
| 沒有繁體中文字幕 | 確認網站的雙語字幕開關已開啟、影片正在播放，且播放器可顯示英文字幕。安裝或更新後須重新整理影片頁。 |
| 顯示「逐句翻譯中」 | 這個播放器目前沒有可用的英文字幕時間軸。可重新選擇英文 CC，讓播放器載入字幕軌。 |
| 翻譯暫時受限 | 等候服務解除限流，或在面板手動切換翻譯來源。 |
| 全螢幕沒有雙字幕 | 使用播放器的全螢幕按鈕。原生子母畫面、直接將影片元素切成全螢幕的模式不支援覆蓋層。 |
| 升級後設定恢復成預設，或出現兩組字幕 | 1.0.0 起擴充功能 ID 改變，Chrome 視為新的擴充功能。在 `chrome://extensions` 移除舊版並重新設定；ChatGPT 本機助手要重新執行安裝程式。 |
| 課程字幕匯出或上傳失敗 | 對照畫面訊息，見[課程字幕匯出的疑難排解](docs/course-export.md#疑難排解)。 |

擴充功能使用播放器提供的英文字幕，包括英文自動字幕。首次播放、快轉或切換影片時，還未準備的字幕要等翻譯回應。譯文品質也會受原文字幕影響。

## 開發與貢獻

歡迎回報繁中用詞、字幕呈現和網站相容性問題。中文文件採用臺灣常見用語。[貢獻指南](CONTRIBUTING.md) · [更新紀錄](CHANGELOG.md) · [隱私權與權限](PRIVACY.md)

雙語課堂的程式碼採 GPL-3.0 授權。[授權條款](LICENSE) · [第三方參考與致謝](NOTICE.md)

本專案是獨立維護的非官方擴充功能，與 Udemy、YouTube、Apple、Google 或 OpenAI 無隸屬關係。開源授權不涵蓋第三方商標、平台影片或字幕內容。
