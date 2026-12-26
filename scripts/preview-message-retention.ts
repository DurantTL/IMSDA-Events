/** Read-only: counts what the message history retention step (#179) would remove. No address or content is printed. */
import { previewExpiredMessageHistory } from "@/modules/communications/message-retention";
import { getPrisma } from "@/lib/prisma";

async function main() {
  console.log(JSON.stringify(await previewExpiredMessageHistory(), null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => getPrisma().$disconnect());
