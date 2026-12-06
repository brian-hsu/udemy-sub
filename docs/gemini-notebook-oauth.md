# Gemini Notebook OAuth 設定

一鍵上傳要用 Google OAuth 取得 Gemini Notebook 的存取權杖。Gemini Notebook API 不接受 API 金鑰，所以要在 Google Cloud 專案中建立 OAuth 用戶端。發布者完成以下設定後，將 Client ID 寫進擴充功能，使用者就不必自己設定。使用者也可以照同樣步驟建立自己的用戶端，再填入匯出頁的「進階設定」。

## 擴充功能 ID 與重新導向 URI

`extension/manifest.json` 的 `key` 讓擴充功能 ID 固定為 `nechhkffmicnoombhcghblgfebbpjpdp`。OAuth 重新導向 URI 是：

```text
https://nechhkffmicnoombhcghblgfebbpjpdp.chromiumapp.org/
```

匯出頁的「進階設定」會顯示目前安裝版本實際使用的 URI。若日後上架 Chrome 線上應用程式商店時取得不同的 ID，請把新的 URI 也加入 OAuth 用戶端。

## 建立 OAuth 用戶端

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 建立或選擇專案。
2. 到 [Gemini Notebook API](https://console.cloud.google.com/apis/library/notebook.googleapis.com) 頁面啟用 API。
3. 到「Google 驗證平台」設定 OAuth 同意畫面：
   - 使用者類型選「外部」。
   - 在「資料存取」新增範圍 `https://www.googleapis.com/auth/notebook`。
   - 發布狀態為「測試中」時，只有「目標對象」裡的測試使用者能登入（最多 100 位）。要開放所有人使用，須將應用程式發布為「正式版」，並視範圍等級申請 Google 驗證。驗證完成前，使用者會看到「Google 尚未驗證這個應用程式」的警告。
4. 到「用戶端」建立 OAuth 用戶端 ID：
   - 應用程式類型選「網頁應用程式」。
   - 「已授權的重新導向 URI」填入上一節的 URI。
5. 複製 Client ID（格式為 `數字-字串.apps.googleusercontent.com`）。網頁應用程式的用戶端密碼不會用到，請勿寫進擴充功能。

## 寫入擴充功能

將 Client ID 填入 `extension/export/notebook.js` 的 `BUILTIN_CLIENT_ID`，重新載入擴充功能。Client ID 不是機密，可以公開在原始碼中。

## 使用限制

- Gemini Notebook API 目前為公開預覽，預覽期間免費。
- 使用者端的帳戶需求、上傳方式與限制見[課程字幕匯出說明](course-export.md)。
- 每個 Google Cloud 專案的寫入與讀取各為每分鐘 100 次，由使用同一個 OAuth 用戶端的所有使用者共用。

參考：[Gemini Notebook API](https://developers.google.com/notebook/docs) · [驗證](https://developers.google.com/notebook/docs/authentication) · [來源](https://developers.google.com/notebook/docs/sources) · [速率限制](https://developers.google.com/notebook/docs/rate-limits)
