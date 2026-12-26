export const environment = {
  production: true,
  apiBaseUrl: '/api/v1',
  wsBaseUrl: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/voice`,
};
