<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

## Internationalization
- Keep bilingual UI strings in `src/lib/i18n.ts`, use `useTranslation()` in views, and restore persisted language only after hydration so server and browser markup stay consistent.

## Certificate access
- Keep public certificate responses field-limited and issue private asset links only after verifying certificate ownership, preserving verification without exposing stored files.
