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

## Messenger AI туслах (src/bot)

Chipmo (3 пэйж) болон Entry Accounting пэйжийн Messenger чатад AI хариулна. Брэндийг page_id-аар ялгана (`src/bot/brands.js`).

- **Хариулна:** мэдлэгийн сан `kb/chipmo/*.md`, `kb/entry/*.md` бүхэлдээ system prompt-д ордог, prompt caching асаалттай. Үндсэн загвар `BOT_MODEL` (Haiku 5.5); хэцүү асуултад бот `think_harder` дуудаж `BOT_MODEL_HARD` (Sonnet 5.5) руу шилжинэ. Сүүлийн 20 мессежийг харна.
- **Лид:** `save_lead` → `bot_leads` хүснэгт + Telegram мэдэгдэл.
- **Хүнд шилжүүлэх:** `handoff_to_human` → тухайн ярианд бот 24 цаг дуугүй, Telegram мэдэгдэл. Пэйжийн админ гараар хариулбал (өөр app-ын echo) бот мөн 24 цаг дуугүй болно.
- **Үнийн санал (Chipmo):** `send_price_offer` → `assets/bizpro/` доторх 11 зургийг дарааллаар нь илгээнэ (нэг хэрэглэгчид 7 хоногт нэг удаа). Зургууд `https://<BASE_URL>/media/bizpro/chipmo-une-sanal-01.png` … `-11.png` хаягаар нээлттэй.
- **Урсгал:** `POST /webhooks/messenger` гарын үсгийг (`X-Hub-Signature-256`, `FB_APP_SECRET`) шалгаад шууд 200 буцаана → event бүр `jobs` хүснэгтэд `kind='bot_reply'` (message.mid-ээр давхардал шүүнэ) → 1 секунд тутмын тусдаа worker хариулна. 60 секундын нийтлэх scheduler bot_reply-д хүрэхгүй.
- **Хязгаар:** нэг хэрэглэгч өдөрт 40 мессеж, өдөрт нийт 2000 AI дуудлага (env-ээр өөрчилнө).

### MCP tool-ууд (Claude чатаас)
| Tool | Юу хийх |
|---|---|
| `list_conversations`, `get_conversation` | Чатууд, мессежүүд |
| `bot_pause`, `bot_resume` | Тухайн чатад ботыг зогсоох / сэргээх |
| `list_leads` | Цуглуулсан лидүүд |
| `bot_reply_manual` | Пэйжийн нэрээр гараар хариулах (сүүлийн мессежээс 24 цагийн дотор), ботыг 24 цаг зогсооно |
| `bot_subscribe_page` | Пэйжийг webhook-д бүртгэх (`messages, messaging_postbacks, message_echoes`) |
| `bot_page_diagnostics` | Пэйжид холбогдсон бүх app, ice breaker, greeting-ийг харуулах |
| `bot_set_ice_breakers` | Messenger-ийн санал болгох эхний асуултуудыг солих / устгах |
| `bot_delete_user_data` | Хэрэглэгчийн хүсэлтээр түүний чат, мессеж, лидийг бүрмөсөн устгах |

### Тохиргоо (кодоос гадуур)
1. **Railway variables:** `ANTHROPIC_API_KEY`, `MESSENGER_VERIFY_TOKEN` (урт санамсаргүй мөр), хүсвэл `BOT_MODEL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`. `FB_APP_SECRET` аль хэдийн байгаа. Эхний хоёр байхгүй бол бот унтраалттай.
2. **Эрх:** `FB_SCOPES`-д `pages_messaging`, `pages_manage_metadata` нэмэгдсэн. Deploy болсны дараа `/auth/status?key=<MCP_SECRET>` → **Connect with Facebook**-оор дахин нэвтэрч token-оо шинэчилнэ (эрх асуухад зөвшөөрнө).
3. **Meta app → Messenger → Webhooks:** Callback URL `https://<BASE_URL>/webhooks/messenger`, Verify token = `MESSENGER_VERIFY_TOKEN`. Талбарууд: `messages`, `messaging_postbacks`, `message_echoes`.
4. **Пэйж бүрийг бүртгэх:** Claude-оос `bot_subscribe_page` (`["all"]` эсвэл пэйжүүдийн нэр).
5. **Анхаар — Development mode:** бот зөвхөн app-д role-той (admin/developer/tester) хүмүүст хариулна. Олон нийтэд нээхийн өмнө **Business Verification** болон `pages_messaging` (Advanced Access) **App Review** шаардлагатай. Хүлээх хооронд ажилтнуудаа App roles → Testers-д нэмж туршина.
6. **24 цагийн дүрэм:** бот зөвхөн хэрэглэгчийн мессежид `RESPONSE`-ээр хариулна; 24 цагийн дараа сурталчилгааны мессеж явуулахгүй.
7. **Нууцлалын хуудсууд:** `/privacy`, `/data-deletion`, `/terms` (монгол, англи). App Settings → Basic дээр Privacy Policy URL, Terms URL, User data deletion URL болгон оруулна. Холбоо барих и-мэйл нь `PRIVACY_CONTACT_EMAIL` (default `info@chipmo.mn`).
8. **Эхлэх үеийн шалгалт:** бот асах бүрт Chipmo, Entry пэйж тус бүрт холбогдсон app-ууд, ice breaker, greeting-ийг deploy log-д бичнэ. `BOT_ICE_BREAKERS` (JSON, жишээ нь `{"103941191433888":["RFID системийн үнэ хэд вэ?"]}`) өгвөл тэр асуултуудыг пэйжид тохируулна.
9. **Хуучин бот:** Railway дээрх тусдаа `chipmo-fb-bot` сервисийг пэйжид бүү subscribe хий — хоёр бот зэрэг хариулна.

### Чанар
- `npm test` — webhook гарын үсэг, давхардал, hand-off, echo-pause, лид, үнийн санал, LLM tool loop. `TEST_DATABASE_URL` өгвөл Postgres дээрх бүрэн урсгалыг мөн шалгана.
- `ANTHROPIC_API_KEY=... npm run eval [-- chipmo|entry]` — `evals/*.jsonl` (брэнд тус бүрт 30+ асуулт: хариулах / лид / хүнд шилжүүлэх / үнийн санал) бодит загвар дээр ажиллаж pass/fail тайлан гаргана.
- Бүх яриа `bot_messages`-д хадгалагдана. Долоо хоног бүр муу хариултыг `kb/`-д нэмж, eval-д асуулт нэмнэ.
- `kb/` доторх `[ЛИЛ ШАЛГАНА]` тэмдэгтэй мөрийг бот хэрэглэгчид хэлэхгүй — баталгаажуулаад тэмдгийг арилгана.

## Удирдлагын самбар (/admin)

`https://<домэйн>/admin` хаягаар орно. Эзэмшигч нэвтрэх нэрийг хоосон орхиж `MCP_SECRET`-ээр, ажилтнууд өөрсдийн нэр, нууц үгээр нэвтэрнэ (12 цагийн session, HttpOnly cookie, 15 минутад 10 буруу оролдлогын хязгаар). **Ажилтнууд** хэсэгт эзэмшигч ажилтан нэмж, эрх солих, идэвхгүй болгох, нууц үг шинэчилнэ. Ажилтан чат, лид, асуулттай ажиллана; тохиргоо, пэйж, ажилтан, үйлдлийн бүртгэл, өгөгдөл устгах нь зөвхөн эзэмшигчид. **Бүртгэл** хэсэгт хэн хэзээ юу хийснийг (нэвтрэх, хариу бичих, ботыг зогсоох, лид, тохиргоо) харна; ажилтны бичсэн хариу чатад нэртэйгээ харагдана.

**Facebook-ээр нэвтрэх.** `FB_APP_ID`, `FB_APP_SECRET` тохируулсан бол нэвтрэх хуудсанд "Facebook-ээр нэвтрэх" товч гарна (`public_profile` ба `pages_show_list`: Business төрлийн апп зөвхөн `public_profile` асуухыг зөвшөөрдөггүй; уншдаг нь зөвхөн нэр, Facebook ID. Facebook Login for Business-ийн тохиргоо ашиглах бол `FB_LOGIN_CONFIG_ID`-д түүний ID-г өгнө). Анх нэвтэрсэн хүн идэвхгүй хүсэлт болж үүснэ, эзэмшигч **Ажилтнууд** хэсэгт эрхийг нь сонгоод баталж эсвэл татгалзана (Telegram мэдэгдэл тохируулсан бол мэдэгдэл очно). Meta аппын Facebook Login → Settings → Valid OAuth Redirect URIs-д `https://<домэйн>/admin/login/facebook/callback`-ийг нэмнэ. Апп Development горимд байх үед зөвхөн апп дээр үүрэгтэй (Admin, Developer, Tester) хүмүүс Facebook-ээр нэвтэрч чадна; апп Live болсны дараа хэн ч хүсэлт илгээж болох ч эзэмшигч батлахгүй бол нэвтэрч чадахгүй. Эзэмшигчийн `MCP_SECRET` нэвтрэлт хэвээр ажиллана.

Хажуугийн цэстэй, утсан дээр доод цэстэй, харанхуй горимтой (системээр эсвэл сарны товчоор).

- **Тойм:** өнөөдрийн үзүүлэлтүүд өчигдрийн мөн цагтай харьцуулсан, ажилтны хариу өгөх хугацаа (бот шилжүүлснээс ажилтан анх хариулах хүртэл, медиан), хариу хүлээж буй чат, бот авчирсан борлуулалт, өдрийн AI зардлын хязгаар, 14 хоногийн мессеж ба зардлын график, загвар тус бүрийн токен ба зардал.
- **Чатууд:** Messenger шиг жагсаалт + яриа; пэйж, төлөвөөр шүүх; ботыг зогсоох/үргэлжлүүлэх; пэйжийн нэрээр гараар хариулах (24 цагийн дотор); харилцагчийн өгөгдлийг устгах.
- **Лидүүд:** борлуулалтын төлөв (Шинэ → Холбогдсон → Санал илгээсэн → Борлуулалт болсон / Алдсан), дүн ба тэмдэглэл, бот авчирсан борлуулалтын нийт дүн, хөрвүүлэлт, брэнд ба төлөвөөр шүүх, CSV татах.
- **Асуултууд:** бот мэдлэгийн сангаас хариулж чадаагүй (`note_unknown_question`), ажилтанд шилжүүлсэн, AI хязгаарт хүрсэн асуултууд; "Шийдсэн" гэж тэмдэглэнэ.
- **Пэйжүүд:** webhook-д холбогдсон апп, сүүлийн чатыг аль апп барьж байгаа ба бот руу шилжүүлэх, санал болгох асуултууд.

Өдрийн AI зардлын хязгаар: `BOT_DAILY_COST_USD` (анхдагч 5, 0 бол унтарна). Хүрвэл бот маргааш хүртэл AI дуудахгүй, харилцагчид "Менежер удахгүй холбогдоно" гэж хэлээд чатыг ажилтанд шилжүүлж, Telegram-аар өдөрт нэг удаа мэдэгдэнэ.

Startup дээр өөр аппын барьж буй чатуудыг авах: `BOT_TAKE_THREADS_FROM={"<pageId>":"<appId>"}` (`BOT_TAKE_THREADS_LIMIT`, анхдагч 25).

**Автомат хариулт** (`/admin/auto`, Chipmo пэйжүүд):
- Шинэ чатын анхны мессеж (story-ний хариу, Click-to-Messenger зар, "Мессеж илгээх" товч) ирэхэд ботын хариултын дараа сонгосон хавсралтууд очно. Ямар хавсралт, ямар дарааллаар, нэг хүнд хэдэн хоногт нэг удаа гэдгийг тохируулна. `BOT_AUTO_PRICE_OFFER=0` нь тохиргоо хадгалагдаагүй үеийн анхдагчийг унтраана.
- Пост, reel-д коммент бичсэн хүнд Messenger-ээр нэг хувийн хариу ба "Үнийн санал авах" товч очно (нэг комментод, нэг хүнд нэг пост дээр нэг удаа; түлхүүр үгээр шүүж болно). Хүн товчийг дарахад коммент хэсгийн хавсралтууд очно. Ажиллахын тулд Meta аппын Webhooks → Page хэсэгт `feed` талбарыг идэвхжүүлсэн байх, тохиргоог хадгалахад пэйжийг `feed`-д холбоно.

- **Хавсралт.** Анхны мессеж, коммент, санал болгох асуулт бүрийн хариулт өөрийн хавсралтын жагсаалттай: үнийн саналын 11 зураг (анхдагч багц) ба самбараас оруулсан зураг, PDF (PNG, JPG, GIF, PDF; 8 MB хүртэл; төрлийг файлын агуулгаар шалгана). Нэмэх, дарааллыг солих, хасахыг тухайн хариулт дээр хийнэ. Файлууд Postgres-д (`bot_files`) хадгалагдаж redeploy-д алга болохгүй, зөвхөн эзэмшигч оруулж, харж, устгана; Messenger руу нэг удаа upload хийгдээд дахин ашиглагдана. Устгасан файл хариултаас автоматаар хасагдана.

Самбарын зардлын тооцооны үнийг `BOT_MODEL_PRICES={"model":{"input":USD,"output":USD}}` (1M токен тутамд)-ээр өөрчилнө.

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
