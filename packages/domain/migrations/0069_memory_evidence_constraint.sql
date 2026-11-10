ALTER TABLE "memory_item" DROP CONSTRAINT "memory_item_system_admission_check";--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_system_admission_check" CHECK ("memory_item"."proposed_by_type" <> 'system' or (
      "memory_item"."scope" = 'room' and "memory_item"."confirmed_by" is null and "memory_item"."confirmed_at" is null and (
        "memory_item"."content_erased_at" is not null or (
          "memory_item"."admission" is not null and coalesce("memory_item"."admission"->>'verdict' = 'supported', false)
          and coalesce(jsonb_typeof("memory_item"."admission"->'evidence') = 'array', false)
          and coalesce(jsonb_array_length("memory_item"."admission"->'evidence') > 0, false)
          and jsonb_array_length(jsonb_path_query_array("memory_item"."admission", '$.evidence[*] ? (@.quote != "" && @.seq > 0 && @.start >= 0 && @.end > @.start && (@.author.type == "user" || @.author.type == "agent") && @.author.id != "" && @.assertedAt != "")')) = jsonb_array_length("memory_item"."admission"->'evidence')
          and coalesce(length("memory_item"."admission"->>'validatedAt'), 0) > 0
          and coalesce(length("memory_item"."admission"->'extractor'->>'model'), 0) > 0
          and coalesce(length("memory_item"."admission"->'extractor'->>'version'), 0) > 0
          and coalesce(length("memory_item"."admission"->'extractor'->>'configuration'), 0) > 0
          and coalesce(length("memory_item"."admission"->'verifier'->>'model'), 0) > 0
          and coalesce(length("memory_item"."admission"->'verifier'->>'version'), 0) > 0
          and coalesce(length("memory_item"."admission"->'verifier'->>'configuration'), 0) > 0
          and cardinality("memory_item"."source_seqs") > 0
        )
      )));