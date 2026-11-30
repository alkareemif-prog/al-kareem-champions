# Transparent Exam Integrity Upgrade

## Build
- Add a private snapshot bucket, an access-controlled `proctoring_logs` table, and an optional per-question timer setting for competitions.
- Gate exam start on clear camera consent and active camera preview; show an ongoing camera indicator, request fullscreen from the Start action, record focus/fullscreen/camera events, and clean up streams and listeners when the exam ends.
- Add deterministic per-attempt question and option ordering, forward-only navigation, per-question countdowns, and elapsed-time records.
- Add an admin integrity report with risk bands, timestamped events, private signed snapshot previews, and time-per-question totals; translate new participant/admin text in English and Bengali.
- Verify language preference persistence, run the available typecheck/build checks, and review the current build diagnostics.

## Safety and technical notes
- Camera use and periodic snapshots will be disclosed before consent and visibly indicated during the exam; capture will not be hidden.
- Snapshots will stay in private storage and be readable only by the participant and authorized administrators. Browser-side signals are deterrents, not a guarantee against tampering.
- Use the existing authenticated database client and policies; keep the answer key server-side and map shuffled options back to their original answer indices.