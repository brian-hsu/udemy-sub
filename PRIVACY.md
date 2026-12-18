# 隱私權與權限

雙語課堂會讀取要翻譯的英文字幕或網頁文字。資料會送往哪裡，取決於使用的功能和字幕翻譯來源。擴充功能未加入遙測或廣告追蹤。

## 何時會傳送文字

| 功能或來源 | 處理方式 |
| --- | --- |
| 整頁與 Ctrl 懸停翻譯 | 把待翻譯的可見段落或游標下方的文字送至 Google 翻譯（`translate.googleapis.com`）。整頁翻譯預設關閉。懸停翻譯在按住 Ctrl 且游標指向可翻譯的文字時執行。 |
| Google 翻譯字幕 | 傳送英文字幕文字至 `translate.googleapis.com`。 |
| MyMemory 字幕 | 傳送英文字幕文字至 `api.mymemory.translated.net`。 |
| Microsoft 翻譯字幕 | 傳送英文字幕文字至 `edge.microsoft.com`。 |
| ChatGPT 訂閱翻譯 | 選用的本機助手連線到 `auth.openai.com` 授權，並以帳號權杖呼叫 `api.openai.com` 查詢模型及傳送字幕文字與翻譯指示。 |
| Chrome 本機字幕翻譯 | Chrome 下載模型後，在裝置上翻譯字幕文字。 |
| Udemy 課程字幕匯出 | 只有按下「開始匯出」或「一鍵上傳至 Gemini Notebook」時才會讀取：由原課程分頁透過既有 Udemy 登入狀態查詢章節與字幕，下載字幕檔時不附上登入憑證。TXT 在裝置上產生，不會傳送至翻譯服務。 |
| YouTube 影片字幕匯出 | 只有按下「開始匯出」、「一鍵上傳至 Gemini Notebook」或搜尋結果的「匯入筆記本」時才會讀取。從搜尋結果匯入時，會在背景開啟該影片的靜音分頁讀取字幕，讀完即關閉。讀取方式：由原影片分頁讀取播放器已提供的英文字幕軌；若 YouTube 不直接提供，會暫時開啟播放器的英文字幕取得字幕，完成後還原原本的字幕設定。TXT 在裝置上產生，不會傳送至翻譯服務。 |
| 一鍵上傳至 Gemini Notebook | 只有按下「一鍵上傳」、「連結 Google 帳戶」、搜尋結果的「匯入筆記本」，或開啟搜尋結果頁的快速匯入面板（讀取筆記本清單）時，才會透過 `accounts.google.com` 以 OAuth 取得僅限 Gemini Notebook 的存取權杖，並以該權杖呼叫 `notebook.googleapis.com` 讀取筆記本與來源清單、建立筆記本及上傳課程或影片字幕 TXT。字幕會成為你 Google 帳戶中筆記本的來源，由 Google 依其規範處理。中斷連結時會向 `oauth2.googleapis.com` 撤銷權杖。 |

Google、MyMemory 和 Microsoft 的翻譯請求不附上瀏覽器憑證或來源頁面的 referrer。服務仍會收到來源 IP 等一般連線資訊，並依各自的規範處理資料。[Google 隱私權政策](https://policies.google.com/privacy) · [MyMemory 服務條款](https://mymemory.translated.net/doc/terms_conditions.php) · [Microsoft 隱私權聲明](https://privacy.microsoft.com/privacystatement) · [OpenAI 隱私權政策](https://openai.com/policies/privacy-policy/)

## 裝置上的資料

- 字幕和懸停翻譯設定、快取更新記號、本機模型狀態和 ChatGPT 助手的安裝識別碼儲存在 `chrome.storage.local`。
- 免金鑰雲端字幕來源的譯文快取在 `chrome.storage.session`。每個網站的每個來源最多保存 500 句，單句有效期最長 24 小時，關閉瀏覽器會清除。影片分頁、本機字幕翻譯、ChatGPT 譯文和網頁譯文另使用記憶體快取。
- 在擴充功能面板按「清除快取」，可以清除目前所選網站的字幕譯文快取。重新整理分頁會移除該頁顯示的翻譯與分頁記憶體。
- 匯出的字幕只暫存在匯出分頁的記憶體；按「下載 TXT」會由 Chrome 將檔案儲存到裝置。
- Gemini Notebook 的 Google 存取權杖保存在 `chrome.storage.session`，關閉瀏覽器會清除；是否已連結的標記、自訂的 OAuth Client ID，以及 YouTube 上次選擇的筆記本識別碼保存在 `chrome.storage.local`。擴充功能不會取得或保存 Google 密碼與更新權杖。
- 選用 ChatGPT 時，帳號資料與 OAuth 權杖保存在本機助手的使用者專用設定目錄。登出會清除本機權杖，並嘗試撤銷伺服器上的授權。

## Chrome 權限

| 權限 | 用途 |
| --- | --- |
| `storage` | 儲存擴充功能設定與暫存譯文。 |
| `activeTab` 和 `scripting` | 使用者開啟面板或按快捷鍵後，對目前分頁啟用網頁翻譯。 |
| Udemy、Udemy CDN 和 YouTube 的 HTTPS 網域 | 讀取播放器字幕並顯示譯文，或在使用者操作時匯出 Udemy 課程字幕與 YouTube 影片字幕。Udemy 的 HTTPS WebVTT 檔和 YouTube 播放器讀取的字幕回應有大小限制。 |
| `tv.apple.com` | 啟用 Apple TV 雙語字幕後，讀取播放器選取的英文字幕並顯示譯文。不存取 Apple 帳號或下載影片。 |
| Google 翻譯、MyMemory、Microsoft Edge 的指定 HTTPS 網域 | 傳送待翻譯的字幕或網頁文字並接收譯文。 |
| 選用 `nativeMessaging` | 由使用者授權，讓擴充功能能與 ChatGPT 本機助手通訊。 |
| 選用 `identity`、`notebook.googleapis.com` 和 `oauth2.googleapis.com` | 第一次一鍵上傳時由使用者授權，用來登入 Google、上傳字幕至 Gemini Notebook 及撤銷權杖。 |
