module.exports = {
  apps: [
    {
      name: "dbvault",
      script: "env.sh",
      args: "node app.js",
      interpreter: "/bin/sh",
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
