-- Pause a student's "needs attention" warnings (holiday, illness, checked)
ALTER TABLE "users" ADD COLUMN "alerts_paused_until" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "alerts_paused_reason" TEXT;
