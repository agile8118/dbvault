# add this to your ~/.bashrc or ~/.zshrc to run dbvault from anywhere

DBVAULT_DIR="/home/ubuntu/dbvault"

dbvault() {
  "$DBVAULT_DIR/env.sh" node "$DBVAULT_DIR/app.js" "$@"
}
