export const environment = {
  production: false,
  apiBaseUrl: '/api/v1',
  wsBaseUrl: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/voice`,
  trainerName: 'Your Training Supervisor',
  trainerContact: 'Ask your programme coordinator for the local trainer contact.',
};
