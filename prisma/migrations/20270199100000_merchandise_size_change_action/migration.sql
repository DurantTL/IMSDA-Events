-- Staff size change on an unpaid merchandise order (#148). Additive: one enum value so the change is recorded in the order history. Applying it in production is a human step.

-- AlterEnum
ALTER TYPE "MerchandiseOrderAction" ADD VALUE 'CHANGE_SIZE';
