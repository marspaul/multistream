# MultiStream

同時看多台 Twitch + YouTube 直播的單頁網頁（類似 multitwitch.tv，但可以混 YouTube）。

網址：https://marspaul.github.io/multistream/

## 用法

- 左上「＋ 編輯清單」貼網址，一行一個（也可用空白、逗號分隔），⌘/Ctrl+Enter 套用
  - Twitch：`https://www.twitch.tv/頻道`、`tw:頻道`，或直接打頻道名
  - YouTube：`watch?v=`、`youtu.be/`、`/live/` 網址，或 `yt:影片ID`
  - YouTube 頻道正在進行的直播：`https://www.youtube.com/channel/UC…` 或 `ytc:UC…`
  - `@帳號` 網址不支援（嵌入需要頻道 ID 或影片 ID）
- 2×2 / 3×3 / 4×4 切換宮格；超出格數的直播不會載入
- 每格滑鼠移上去會出現控制列：點名稱或 ⤢ 放大、🔇/🔊 開關這台聲音（可同時開多台；放大時會只留放大那台的聲音），工具列「全部靜音」一鍵關掉、💬 切聊天室、✕ 移除
- 放大模式下，點下方任一縮圖就換它放大；Esc 或「回到宮格」回去
- 每台有彩色編號（1–9、a–z），按鍵盤對應鍵或點工具列的彩色按鈕直接放大，0 或 Esc 回宮格（如果剛點過影片，要先點一下網頁空白處，鍵盤才會回到網頁）
- 這是純靜態網頁，每個人開都在自己的瀏覽器跑，朋友可以同時用、各看各的
- 右側聊天室上方的頻道分頁可以切換；放大哪台聊天室就跟著切
- 清單存在瀏覽器，也寫在網址 `#` 後面，「🔗 分享連結」可複製

## 畫質

- Twitch：宮格固定 480p，放大那台切成 auto
- YouTube：官方 API 已不能指定畫質，由 YouTube 依格子大小自動決定

## 本機測試

Twitch 嵌入需要網頁在 http(s) 網域上，直接開檔案不行：

```
python3 -m http.server 8765
```

然後開 http://localhost:8765/
