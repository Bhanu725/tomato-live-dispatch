import { payment } from "./client";
const [id, total] = process.argv.slice(2);
if (!id || !total) throw Error("npm run pay -- ORDER_UUID AMOUNT_IN_PAISE");
payment(id, Number(total)).then(console.log);
