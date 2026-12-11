# fb-pages-mcp

Claude-оос Facebook пэйжүүдээ удирдах MCP сервер: пост, Reels, Story нийтлэх, хуваарьт оруулах, статистик, коммент.
Higgsfield (видео/зураг), ElevenLabs (дуу хоолой) MCP-тэй хамт ажиллана.

## Tools

| Tool | Юу хийх |
|---|---|
| `list_pages` | Холбогдсон пэйжүүд |
| `publish_post` | Текст / линк / зураг (олон) / видео пост, хуваарьтай (Meta native, 10 мин – 29 хоног) |
| `publish_reel` | Reels (9:16, 3–90 сек), хуваарьтай (Meta native) |
| `publish_story` | Зураг/видео Story; хуваарьтайг серверийн дараалал нийтэлнэ |
| `compose_video` | Видео + voiceover + хөгжим → 1080×1920 MP4, нийтийн URL |
| `list_posts`, `get_page_insights`, `get_post_insights` | Статистик |
| `list_scheduled`, `cancel_scheduled`, `delete_post`, `get_video_status` | Удирдлага |
| `list_comments`, `reply_comment` | Коммент |

Бүх нийтлэх tool `pages` массив авна: id, нэр (хэсэгчилсэн ч болно) эсвэл `["all"]`.
Цаг заагаагүй offset-гүй бол Улаанбаатарын цаг (+08:00) гэж уншина.

## Тохиргоо

### 1. Meta app
1. https://developers.facebook.com/apps → **Create app** → use case: **Manage everything on your Page**.
2. App settings → Basic: **App ID**, **App Secret** хуулж авна (чатанд бүү оруул).
3. Facebook Login → Settings → **Valid OAuth Redirect URIs**: `https://<BASE_URL>/auth/callback`
4. App-ыг **Development** горимд үлдээнэ: зөвхөн өөрийн (app admin) пэйжүүд дээр ажиллахад App Review хэрэггүй.

### 2. Railway variables (app service)
`DATABASE_URL=${{Postgres.DATABASE_URL}}`, `BASE_URL`, `MCP_SECRET`, `TOKEN_ENC_KEY`, `FB_APP_ID`, `FB_APP_SECRET`.
`/data` дээр volume холбоно (compose_video-ийн файлууд).

### 3. Пэйж холбох
Браузерт: `https://<BASE_URL>/auth/status?key=<MCP_SECRET>` → **Connect with Facebook** → бүх пэйжээ сонгоно.
Пэйж нэмэх/эрх шинэчлэх бол дахин нэвтэрнэ.

### 4. Claude-д нэмэх
claude.ai → Settings → Connectors → **Add custom connector** → URL: `https://<BASE_URL>/mcp/<MCP_SECRET>`

## Аюулгүй байдал
- MCP URL дотор нууц түлхүүр бий — URL-ыг хэнд ч бүү өг. Алдагдвал `MCP_SECRET`-ийг солиод connector-оо шинэчил.
- Page token-ууд AES-256-GCM-ээр шифрлэгдэж Postgres-д хадгалагдана.
- `/media/*` файлууд тааж олох боломжгүй нэртэй, 14 хоногийн дараа устна.

## Хязгаарлалт
- Story-г Meta хуваарьт оруулдаггүй тул энэ сервер минут тутам шалгаж нийтэлнэ.
- Нийтлэх медиа нь нийтэд нээлттэй https URL байх ёстой (Meta өөрөө татаж авна).
- Ажил дундуур тасарвал давхар нийтлэхгүйн тулд автоматаар дахин оролдохгүй, `failed` болгоно.

## Local
```bash
npm install
DATABASE_URL=... MCP_SECRET=... TOKEN_ENC_KEY=$(openssl rand -hex 32) npm start
```
