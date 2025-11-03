module.exports = {
  apps: [{
    name: 'opn-faucet',
    script: '/var/www/Faucet/backend/server.js',
    cwd: '/var/www/Faucet/backend',  // Add this line
    instances: '1',
    exec_mode: 'cluster',
    max_memory_restart: '500M',
    env: {
      NODE_ENV: 'production',
      PORT: 3001
    }
  }]
};