# 貢獻指南

歡迎用繁體中文提交 GitHub Issue 或 Pull Request。回報問題時，請附上擴充功能與 Chrome 版本、作業系統、重現步驟，以及當時選擇的字幕語言或翻譯來源。若需附上字幕或畫面，請用可公開的範例或先移除帳號資料及課程內容。

## 本機開發

需要 Node.js 22 以上與 Python 3。基本檢查與打包可直接執行。

```bash
npm run check
npm test
npm run package
```

修改擴充功能後，在 `chrome://extensions` 重新載入擴充功能，再重新整理目標分頁。要看模擬播放器可直接開啟 `demo/index.html`，要預覽設定面板可開啟 `extension/popup/popup.html`。模擬播放器使用預先準備的譯文。

瀏覽器整合測試另需 Playwright、Chromium 與 ffmpeg。已安裝 Playwright 時可用 `PLAYWRIGHT_MODULE` 指定其模組路徑，或用下列指令安裝本機測試用相依套件。

```bash
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node scripts/browser-test.mjs
node scripts/page-translation-test.mjs
node scripts/prefetch-test.mjs
node scripts/chatgpt-browser-test.mjs
node scripts/course-export-browser-test.mjs
```

這些測試使用隔離的瀏覽器設定檔、模擬字幕與翻譯回應。可用 `CHROMIUM_PATH` 指定 Chromium 執行檔。預譯測試的量測值與設定面板截圖會存到 `artifacts/`。

## 程式結構

| 路徑 | 內容 |
| --- | --- |
| `extension/background/` | 瀏覽器訊息、字幕來源驗證、翻譯佇列、快取 |
| `extension/content/` | 字幕讀取、時間軸、頁面翻譯、畫面上的字幕與譯文 |
| `extension/popup/` | 繁體中文設定面板 |
| `extension/export/` | Udemy 課程字幕匯出與 Gemini Notebook API 上傳 |
| `extension/native/` | 選用的 ChatGPT 本機助手及安裝程式 |
| `demo/`、`tests/`、`scripts/` | 本機示意、測試、打包 |

新增或修改介面文字時，使用繁體中文與臺灣常見用語，例如「快取」、「分頁」、「擴充功能」。保留品牌及技術名稱，並在需要時提供中文說明。

## 發布版本

同步更新 `package.json`、`extension/manifest.json` 的版本和 `CHANGELOG.md`，執行上方的檢查與測試。GitHub Actions 在推送與 Pull Request 時執行單元測試、檢查及打包。建立 GitHub Release 時，標籤使用 `v<版本>`，附加 `dist/udemy-dual-subtitles-<版本>.zip` 作為可直接解壓載入的套件。[GitHub Releases 說明](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
