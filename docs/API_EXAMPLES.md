# One delivery from a shell

Use Bash with curl, jq and the local .env configured as in README. Use an isolated database with no other online riders nearby. Run the following together so the offer remains fresh.

```bash
set -e
B=http://localhost:3000/api
post(){ curl -fsS -H 'Content-Type: application/json' -H "Authorization: Bearer $1" -d "$3" "$B/$2"; }
A=$(post '' eval/actors '{"riders":1,"customers":1,"restaurants":1,"near":{"lat":28.61,"lng":77.21},"rider_capacity":2}')
C=$(jq -r '.customers[0].token' <<<"$A")
K=$(jq -r '.restaurants[0].token' <<<"$A")
R=$(jq -r '.riders[0].token' <<<"$A")
RID=$(jq -r '.riders[0].id' <<<"$A")
KID=$(jq -r '.restaurants[0].id' <<<"$A")
ORDER=$(jq -nc --arg k "$KID" '{restaurant_id:$k,total:500,delivery_location:{lat:28.62,lng:77.22}}')
ID=$(curl -fsS -H "Authorization: Bearer $C" -H 'Content-Type: application/json' -H 'Idempotency-Key: checkout-1' -d "$ORDER" "$B/orders" | jq -r .id)
npm run pay -- "$ID" 500
post "$K" orders/$ID/status '{"status":"ACCEPTED"}'
post "$R" riders/$RID/location '{"lat":28.61,"lng":77.21}'
post "$K" orders/$ID/status '{"status":"READY"}'
for i in {1..15}; do
  F=$(curl -fsS -H "Authorization: Bearer $R" "$B/riders/$RID/offers" | jq -r '.offers[0].offer_id // empty')
  if [ -n "$F" ]; then break; fi
  sleep 1
done
test -n "$F"
post "$R" riders/$RID/offers/$F/accept '{}'
curl -NsS -H "Authorization: Bearer $C" "$B/orders/$ID/track" &
STREAM=$!
sleep 1
post "$R" orders/$ID/status '{"status":"PICKED_UP"}'
post "$R" riders/$RID/location '{"lat":28.619,"lng":77.219}'
post "$R" orders/$ID/status '{"status":"DELIVERED"}'
sleep 1
kill "$STREAM"
post "$C" support/ask "$(jq -nc --arg id "$ID" '{order_id:$id,question:"Has my food arrived?"}')"
```

The payment command uses scripts/client.ts. The following illustrates what the sender signs. Send exactly the bytes in body. Formatting after signing invalidates the signature.

```js
const t = Math.floor(Date.now()/1000)
const body = JSON.stringify({id:crypto.randomUUID(),type:"payment.succeeded",data:{order_id,amount:500}})
const hex = require("node:crypto").createHmac("sha256",process.env.PAYMENT_WEBHOOK_SECRET)
  .update(t+"."+body).digest("hex")
const headers = {"Content-Type":"application/json","X-Signature":"t="+t+",v1="+hex}
```

Replay checkout with the same key and amount to see the same ID. Change total to receive 409. Remove Authorization to receive 401. Leave the offer untouched for 30 seconds and retry the original acceptance to see a conflict. Inspect a fresh inbox for redispatch.
