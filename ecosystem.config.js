module.exports = {
  apps: [
    {
      name: "dbvault",
      script: "app.js",
      cwd: "/home/ubuntu/dbvault",
      instances: 1,
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
