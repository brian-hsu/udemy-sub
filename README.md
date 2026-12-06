# 雙語課堂｜Udemy、YouTube 繁體中文字幕與網頁翻譯

**看英文課程，不用在影片和翻譯分頁之間來回切換。** 雙語課堂是一款開源 Chrome 擴充功能，將 Udemy、YouTube 與 Shorts 的英文字幕翻成繁體中文，可同時顯示英文原文，方便對照專有名詞。設定介面與文件都使用繁體中文及臺灣常見用語。

[下載安裝 ZIP](https://github.com/brian-hsu/udemy-sub/releases) · [安裝教學](#安裝) · [回報翻譯或相容性問題](https://github.com/brian-hsu/udemy-sub/issues/new)

- **繁體中文字幕**。支援 Udemy、YouTube 和 YouTube Shorts，可顯示英文與繁中雙字幕，或只顯示繁中。可分別調整兩個網站的翻譯來源、字級、顏色和字幕位置。
- **提前翻譯字幕**。取得英文字幕時間軸時，會依播放位置準備後續字幕。播放器只提供畫面字幕時，會逐句翻譯。
- **繁體中文網頁翻譯**。按 **Alt+Q** 開關整頁翻譯，或按住 **Ctrl**，把滑鼠移到想翻譯的文字上。
- **可選擇本機字幕翻譯**。支援的桌面版 Chrome 下載英翻繁中模型後，可在裝置上翻譯字幕。

![模擬課程畫面：上方為英文原文字幕，下方為黃色繁體中文字幕。](demo/bilingual-subtitles.png)

## 安裝

需要桌面版 Chrome 111 以上。尚未上架 Chrome 線上應用程式商店，請依下列步驟手動安裝。

1. 到 [GitHub Releases](https://github.com/brian-hsu/udemy-sub/releases) 下載 `udemy-dual-subtitles-<版本>.zip`（不是 `Source code`）並解壓縮。若要從原始碼安裝，請下載或複製這個儲存庫。
2. 開啟 `chrome://extensions`，啟用「開發人員模式」，按「載入未封裝項目」。
3. 選擇直接包含 `manifest.json` 的資料夾。從原始碼安裝時，選擇 `extension` 資料夾。
4. 在 Chrome 工具列的拼圖選單釘選「雙語課堂」。重新整理已開啟的影片或網頁。

Chrome 有載入未封裝擴充功能的圖文說明。[Chrome 官方安裝說明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## 使用方式

**影片字幕**。在播放器的 CC 選單選擇「英文」或「英文（自動產生）」，再開啟擴充功能面板確認雙語字幕已啟用。YouTube 與 Shorts 第一次使用時需要開啟 YouTube 雙語字幕。在「顯示語言」可選擇「英文 ＋ 繁體中文」或「僅繁體中文」。等待譯文或翻譯失敗時仍會顯示英文。

**YouTube 字幕位置**。在一般影片頁按播放器 CC 旁的「字幕↑／字幕↓」，即可在播放器內和影片下方切換。放在下方時，字幕在標題上方置中顯示，並以細線與標題分隔，不會在影片內重複顯示。位置會記住；進入全螢幕時暫時改在播放器內顯示。

**整頁翻譯**。在一般 HTTP 或 HTTPS 網頁按 **Alt+Q**，或在工具列面板開啟「翻譯網頁」。譯文會顯示在原文下方，優先處理目前畫面。再按一次或關閉開關即可收起譯文。快捷鍵可在 `chrome://extensions/shortcuts` 修改。

**Ctrl 懸停翻譯**。按住 **Ctrl** 並把游標移到文字上，放開 **Ctrl** 即可收起譯文。Udemy、YouTube 可直接使用，其他網頁先在該分頁開啟一次擴充功能面板。面板有獨立的懸停翻譯開關。

## 選擇字幕翻譯來源

| 來源 | 使用方式 |
| --- | --- |
| Google 翻譯（GTX） | 預設雲端字幕來源。 |
| Google 翻譯（Chrome 字典介面） | Google 的另一個雲端介面，可手動切換。 |
| Microsoft 翻譯（Edge） | 將英文字幕翻成繁體中文（`zh-Hant`）。 |
| MyMemory | 翻譯記憶庫與機器翻譯，有每日免費額度。 |
| Chrome 本機翻譯 | 在支援 Translator API 的桌面版 Chrome 按「下載模型」，模型就緒後即可在裝置上翻譯字幕。 |
| ChatGPT 訂閱翻譯 | 使用者授權後，以符合資格的 ChatGPT 訂閱用量翻譯字幕。需要本機助手。 |

雲端字幕來源與網頁翻譯都免填 API 金鑰。整頁與懸停翻譯固定使用 Google 翻譯。雲端服務可能限流或變更介面。想在裝置上翻譯字幕，可選擇 Chrome 本機翻譯。[Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api) · [隱私權與權限](PRIVACY.md)

### 啟用 ChatGPT 訂閱翻譯

在 Linux 或 macOS 安裝 Node.js 22 以上。從專案根目錄執行以下指令。

```bash
node extension/native/install.mjs
```

從 ZIP 安裝時，在含有 `manifest.json` 的目錄執行 `node native/install.mjs`。若 Chrome 顯示的擴充功能 ID 與安裝程式不同，請把 `chrome://extensions` 顯示的 32 字元 ID 加在指令尾端。

重新載入擴充功能並重新整理影片頁，選擇「ChatGPT 訂閱翻譯」，按 **Continue with ChatGPT**，允許本機助手通訊並在 ChatGPT 完成授權。面板會顯示模型和用量狀態。用量達上限時，新請求會暫停，額度恢復後可按「恢復翻譯」。這是選用的預覽功能，只適用於符合資格且已授權的 ChatGPT 帳號；不影響其他翻譯來源。[OpenAI 官方說明](https://developers.openai.com/siwc/token-sharing-open-source) · [ChatGPT 用量設定](https://chatgpt.com/settings/usage)

## 疑難排解

| 情況 | 處理方式 |
| --- | --- |
| 沒有繁體中文字幕 | 確認網站的雙語字幕開關已開啟、影片正在播放，且播放器可顯示英文字幕。安裝或更新後須重新整理影片頁。 |
| 顯示「逐句翻譯中」 | 這個播放器目前沒有可用的英文字幕時間軸。可重新選擇英文 CC，讓播放器載入字幕軌。 |
| 翻譯暫時受限 | 等候服務解除限流，或在面板手動切換翻譯來源。 |
| 全螢幕沒有雙字幕 | 使用播放器的全螢幕按鈕。原生子母畫面、直接將影片元素切成全螢幕的模式不支援覆蓋層。 |
| 原先選了「Google 翻譯 2」 | 更新後會使用預設的 Google 翻譯（GTX），也可以在面板重新選擇使用的來源。 |

擴充功能使用播放器提供的英文字幕，包括英文自動字幕。首次播放、快轉或切換影片時，還未準備的字幕要等翻譯回應。譯文品質也會受原文字幕影響。

## 開發與貢獻

歡迎回報繁中用詞、字幕呈現和網站相容性問題。中文文件採用臺灣常見用語。[貢獻指南](CONTRIBUTING.md) · [更新紀錄](CHANGELOG.md) · [隱私權與權限](PRIVACY.md)

雙語課堂的程式碼採 GPL-3.0 授權。[授權條款](LICENSE) · [第三方參考與致謝](NOTICE.md)

本專案是獨立維護的非官方擴充功能，與 Udemy、YouTube、Google 或 OpenAI 無隸屬關係。開源授權不涵蓋第三方商標、平台影片或字幕內容。
