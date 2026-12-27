# MultiChat YT + Kick (Gratis para teléfono)

Web app adaptable (PWA) + servidor puente liviano en **Node.js** para leer en una sola pantalla los comentarios de **YouTube Live** y **Kick** al mismo tiempo.

## 1. Requisitos gratuitos
- **YouTube:** Una clave gratuita de **YouTube Data API v3** desde Google Cloud Console (`APIs y servicios -> Biblioteca -> YouTube Data API v3 -> Habilitar -> Credenciales -> Crear clave de API`). La cuota gratuita alcanza de sobra para directos largos porque el servidor respeta `pollingIntervalMillis`.
- **Kick:** Solo necesitas el nombre del canal (`slug`, lo que va después de `kick.com/`). Si Kick bloquea la resolución automática desde servidores en la nube, puedes ingresar el número de `chatroom_id` manualmente desde la configuración o en `.env`.

## 2. Probar en tu PC en 2 minutos
1. Instala [Node.js](https://nodejs.org/) (versión 18 o superior).
2. Abre una terminal en esta carpeta y ejecuta:
   ```bash
   npm install
   cp .env.example .env
   ```
3. Abre `.env` y rellena:
   - `YOUTUBE_API_KEY`
   - `YOUTUBE_VIDEO_ID` (el código después de `v=` en tu directo de YouTube)
   - `KICK_CHANNEL_SLUG` (el nombre del canal de Kick)
4. Inicia el servidor:
   ```bash
   npm start
   ```
5. Abre `http://localhost:3000` (o la IP de tu PC en tu Wi-Fi, ej. `http://192.168.1.50:3000`, en el navegador del teléfono).

## 3. Subirlo gratis para usarlo con datos móviles (4G/5G)
1. Sube esta carpeta a un repositorio privado o público en **GitHub**.
2. Crea una cuenta gratuita en **[Render.com](https://render.com)** o **[Railway.app](https://railway.app)**.
3. Crea un **Web Service** conectado a tu repo con:
   - Build command: `npm install`
   - Start command: `npm start`
4. Agrega las mismas variables de `.env` en la sección *Environment Variables*.
5. Copia el enlace `https://tu-app.onrender.com` y ábrelo en el teléfono de tu amigo.

## 4. Instalarlo como app en el teléfono
- **Android (Chrome):** Toca el menú de tres puntos (`⋮`) → **Añadir a pantalla de inicio**.
- **iPhone (Safari):** Toca el botón **Compartir** → **Añadir a pantalla de inicio**.
