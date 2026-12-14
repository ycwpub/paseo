# Lark command topic and current target

Implement in `fix/lark-command-topic-target-20261214`, based on `88af9084250daba01a7369fe5bdeb9331670da1d`.

1. Add failing regressions for real private topics, self-ID pseudo topics, frozen execution/source mismatch, unresolved parents, cross-topic Agent reuse, and explicit current-target prompt data.
2. Normalize personal command topic metadata once at ingress. Preserve real roots and independent threads; ignore only a private self-ID thread without a root or parent. Validate reloaded source scope against the frozen execution before any history read; unknown parent-only scope fails closed.
3. Share the validated scope across prompt preparation, personal transport and history CLI. Keep topic read failures scoped.
4. Include actual roots/threads in Agent reuse keys. Preserve ordinary private-chat reuse and existing reply budgets.
5. Add a final structured current-target block containing the frozen request and source/anchor IDs. Distinguish historical references and memory from the current task; require clarification for ambiguous references without a unique source anchor.
6. Run changed-file Vitest regressions, native wiring checks where affected, server typecheck/build, npm formatting/lint and upstream-budget/overlay checks. Update the existing feature inventory and history boundary doc; save verification evidence in the root workspace.

No commit, merge, installation, daemon restart or live message delivery is part of this change. Prompt instructions guide target resolution but cannot guarantee model interpretation.
