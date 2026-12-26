// Set BACKEND_ORIGIN to your deployed Render backend URL (no trailing slash), e.g.:
//   const BACKEND_ORIGIN = 'https://moodai-backend.onrender.com';
// Leave empty ('') when serving via Docker Compose / Nginx reverse proxy.
const BACKEND_ORIGIN: string = '';

const wsOrigin = BACKEND_ORIGIN
  ? BACKEND_ORIGIN.replace(/^http/, 'ws')
  : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

export const environment = {
  production: true,
  apiBaseUrl: `${BACKEND_ORIGIN}/api/v1`,
  wsBaseUrl: `${wsOrigin}/ws/voice`,
};
