# 課程字幕匯出與 Gemini Notebook 上傳

1.0.0 起，雙語課堂可將一門 Udemy 課程所有可取得的英文字幕合併為 TXT，或一鍵上傳至 Gemini Notebook。匯出的是英文原文，不含譯文或影片，不必開啟雙語字幕，也不必逐一播放單元。目前只支援 Udemy。

## 使用前須知

- 登入可觀看這門課程的 Udemy 帳戶。
- 一鍵上傳需要個人 Google 帳戶，不支援 Google Workspace 帳戶。這個帳戶要先開啟過一次 [Gemini Notebook](https://notebook.google.com/)。
- 一鍵上傳使用 [Gemini Notebook API](https://developers.google.com/notebook/docs)，這個 API 目前是公開預覽，功能與限制可能變動。
- 請只上傳你有權使用及上傳的字幕。

## 操作步驟

1. 在 Udemy 開啟課程的影片單元。按工具列的「雙語課堂」，在「課程字幕匯出」按「匯出／上傳」。匯出頁會在新分頁開啟。
2. 保持原來的課程分頁開啟，匯出頁要透過這個分頁讀取字幕。
3. **一鍵上傳**：在「目標筆記本」選擇既有筆記本，或保留「新增筆記本（以課程名稱命名）」，選好「上傳方式」後按「一鍵上傳至 Gemini Notebook」。第一次使用時，Chrome 會請你允許存取 Google 帳戶與 Gemini Notebook，接著登入 Google 並同意存取筆記本。上傳中可按「停止上傳」。
4. **手動上傳**：按「開始匯出」，完成後按「下載 TXT」。再按「開啟 Gemini Notebook」，用「新增來源」上傳 TXT。

## 上傳方式

| 上傳方式 | 建立的來源 |
| --- | --- |
| 每個影片單元一個來源（預設） | 每個有英文字幕的單元一個來源，依課程順序上傳。 |
| 每個章節一個來源 | 每個章節一個來源。單一章節字幕過長時會提示改用「每個影片單元一個來源」。 |
| 整門課合併為一個來源 | 整門課一個來源。超過 Gemini Notebook 單一來源的字數上限時，依單元切成多個部分。 |

TXT 依章節及影片單元排序，並標示沒有英文字幕或字幕讀取失敗的單元；一鍵上傳時，這些單元不會建立來源。

## Gemini Notebook 的限制

Gemini Notebook 會限制每分鐘的上傳次數、單一來源的字數，以及每個筆記本的來源數量。擴充功能會依上傳上限自動分批，單元多時要等幾分鐘；這次上傳會讓筆記本超過免費方案的來源上限時，會先詢問是否繼續，可改用「每個章節一個來源」減少來源數。實際數值以 Google 文件為準：[速率限制](https://developers.google.com/notebook/docs/rate-limits) · [來源](https://developers.google.com/notebook/docs/sources) · [Gemini Notebook 說明](https://support.google.com/notebooklm/answer/16215270?hl=zh-Hant)

## Google 帳戶與權杖

Google 存取權杖只保存在瀏覽器工作階段，關閉瀏覽器即清除；按「中斷 Google 連結」會清除並撤銷權杖。擴充功能不會取得 Google 密碼或更新權杖。詳見[隱私權與權限](../PRIVACY.md)。

擴充功能已內建 OAuth 用戶端。若要改用自己的用戶端，依 [Gemini Notebook OAuth 設定](gemini-notebook-oauth.md) 建立後，填入匯出頁的「進階設定：使用自己的 OAuth Client ID」。按「改回內建設定」可恢復內建用戶端。

## 疑難排解

| 畫面訊息或情況 | 處理方式 |
| --- | --- |
| 「課程字幕匯出」的按鈕無法按 | 目前分頁不是課程頁。開啟一門課程的影片單元後，再開啟擴充功能面板。 |
| 找不到 Udemy 課程識別碼 | 在 Udemy 開啟這門課的一個影片單元後重試。 |
| 無法讀取這門課程 | 確認已登入 Udemy 且可觀看這門課。 |
| 無法連線至原本的 Udemy 分頁／Udemy 分頁已離開這門課程 | 原來的課程分頁被關閉、重新導向或換了課程。回到課程頁重新整理，再從擴充功能開啟匯出。 |
| Udemy 暫時限制讀取 | 等幾分鐘再重試。 |
| Google 登入時顯示「存取遭封鎖」 | 內建 OAuth 用戶端尚未開放給你的帳戶。依上一節改用自己的 OAuth 用戶端。 |
| 不支援 Google Workspace 帳戶 | 改用個人 Google 帳戶。按「中斷 Google 連結」後重新上傳，在 Google 的帳戶選擇畫面改選個人帳戶（或選「使用其他帳戶」登入）。 |
| 這個 Google 帳戶還沒用過 Gemini Notebook | 用同一個帳戶開啟 [notebook.google.com](https://notebook.google.com/) 一次，再重試。 |
| 沒有授與 Gemini Notebook 權限 | 重新上傳，在 Google 同意畫面勾選允許存取筆記本。 |
| Google 授權無效或已過期 | 按「中斷 Google 連結」後重新上傳。使用自己的 OAuth 用戶端時，確認 Google Cloud 專案已啟用 Gemini Notebook API。 |
| Google 拒絕這項操作 | 你不是這個筆記本的擁有者或編輯者。改選其他筆記本，或新增筆記本。 |
| 筆記本的來源數量已達上限 | 改選其他筆記本或新增筆記本，或改用「每個章節一個來源」。 |
| Gemini Notebook 暫時限制請求次數 | 等一分鐘再重試。 |
