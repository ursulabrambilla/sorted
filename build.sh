#!/bin/sh
# Vercel build step: point the app at the right database.
#   Production deployment (main branch)  -> Supabase "sorted"
#   Every other deployment (previews)    -> Supabase "sorted-sandbox"
# These keys are public "anon" keys: safe in the browser, protected by the database rules.
set -e
if [ "$VERCEL_ENV" = "production" ]; then
cat > config.js <<'EOF'
window.SORTED_CONFIG = {
  env: "production",
  url: "https://zkljnjagiwxzszjerpgw.supabase.co",
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InprbGpuamFnaXd4enN6amVycGd3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4MDU1MzksImV4cCI6MjExMjM4MTUzOX0.w4cPoyL3N7zM8RMjzDNnWpzlB8cnYWRCODQFbengdYc"
};
EOF
else
cat > config.js <<'EOF'
window.SORTED_CONFIG = {
  env: "sandbox",
  url: "https://qgtykoqjumpvxulnjevm.supabase.co",
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFndHlrb3FqdW1wdnh1bG5qZXZtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4MTQwMDIsImV4cCI6MjExMjM5MDAwMn0.fTu-A7vRSu3xTshQDjw9940UCeum3-DZsHSDLilsg1w"
};
EOF
fi
echo "Built config for: ${VERCEL_ENV:-local (sandbox)}"
