#!/bin/sh
set -e

# Wait for DB and Redis (very naive; you can improve with wait-for-it)
echo "Waiting for database and Redis..."
sleep 5

echo "Starting Worker..."
node --max-old-space-size=4096 --expose-gc dist/worker.js
