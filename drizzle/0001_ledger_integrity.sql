ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_available_nonneg" CHECK ("credit_accounts"."available_micro_credits" >= 0);--> statement-breakpoint
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_held_nonneg" CHECK ("credit_accounts"."held_micro_credits" >= 0);--> statement-breakpoint
ALTER TABLE "credit_ledger_entries" ADD CONSTRAINT "ledger_entry_shape" CHECK (("credit_ledger_entries"."entry_type" = 'GRANT' AND "credit_ledger_entries"."available_delta" > 0 AND "credit_ledger_entries"."held_delta" = 0)
        OR ("credit_ledger_entries"."entry_type" = 'RESERVE' AND "credit_ledger_entries"."held_delta" > 0 AND "credit_ledger_entries"."available_delta" = -"credit_ledger_entries"."held_delta")
        OR ("credit_ledger_entries"."entry_type" = 'SETTLE' AND "credit_ledger_entries"."held_delta" < 0 AND "credit_ledger_entries"."available_delta" >= 0
            AND "credit_ledger_entries"."available_delta" <= -"credit_ledger_entries"."held_delta")
        OR ("credit_ledger_entries"."entry_type" = 'RELEASE' AND "credit_ledger_entries"."held_delta" < 0 AND "credit_ledger_entries"."available_delta" = -"credit_ledger_entries"."held_delta")
        OR ("credit_ledger_entries"."entry_type" IN ('REFUND', 'EXPIRE') AND "credit_ledger_entries"."held_delta" = 0));--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_res_reserved_pos" CHECK ("credit_reservations"."reserved_micro_credits" > 0);--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_res_state_consistent" CHECK (("credit_reservations"."status" = 'HELD' AND "credit_reservations"."settled_at" IS NULL AND "credit_reservations"."settled_micro_credits" IS NULL)
        OR ("credit_reservations"."status" = 'SETTLED' AND "credit_reservations"."settled_at" IS NOT NULL AND "credit_reservations"."settled_micro_credits" >= 0
            AND "credit_reservations"."settled_micro_credits" <= "credit_reservations"."reserved_micro_credits")
        OR ("credit_reservations"."status" = 'RELEASED' AND "credit_reservations"."settled_at" IS NOT NULL AND "credit_reservations"."settled_micro_credits" IS NULL));