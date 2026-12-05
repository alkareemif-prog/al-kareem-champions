# Competition Lifecycle Upgrade

## What will change

- Enforce one active competition at a time and replace the single-form creator with a step-by-step multi-round setup.
- Add per-round questions and exam windows, automatic registration/exam/result transitions, and stored qualification outcomes.
- Add participant registration and payment submission/review so paid competitors cannot enter until approved.
- Reorganize the admin panel into Overview, Rounds & Questions, Participants, Payments, and Integrity Reports.
- Show round outcomes and the next available round countdown on participant surfaces, keeping English/Bengali translations and current proctoring safeguards.

## Implementation outline

1. Extend the existing database additively with competition fee/rules data, rounds, registrations, payments, qualifications, and optional round links for questions and attempts. Add grants, RLS, and server-validated exam eligibility.
2. Add a database lifecycle processor on an hourly schedule to transition competition/registration states and record round qualifications when publication times are reached.
3. Add authenticated server functions for the admin wizard, round question bank, participant registration, payment approval/rejection, qualification views, and round-specific exam access.
4. Build the admin tabs and competitor registration/dashboard feedback with the existing green-and-gold design and English/Bengali dictionary.
5. Add focused tests for the active-status and qualification-threshold rules, verify database behavior, then run the TypeScript check and production build.

## Technical details

- Preserve existing single-round competitions by keeping round links nullable and routing legacy exams through the current question/attempt path.
- Enforce the one-active rule in both the admin interface and database, not only in client state.
- Use server/database time for schedule windows; an hourly processor means no more than one hour of transition delay while avoiding constant polling costs.
- Keep payment instructions and amounts per competition; use BDT as the default display currency for this Bangladesh-focused payment flow.
- Keep role checks server-side and use the existing protected server-function and RLS patterns.