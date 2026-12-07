#!/usr/bin/env bash
set -e
pm2 stop meingym

npm ci

prisma generate
prisma migrate deploy
npm run build

#echo "Updating data in DB..."
npm run update-actions
#npm run update-training-exercises
#npm run update-approaches-groups
#npm run create-equip-for-users
npm run update-personal-records

# Оба бэкфилла идемпотентны: флаги должны быть пересчитаны до дайджестов,
# потому что дайджест строит доли «да» по ним.
npm run update-checkup-flags -- --apply
npm run update-digests -- --apply

pm2 start meingym
