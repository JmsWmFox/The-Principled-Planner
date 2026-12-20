# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who want to organize daily and long-range plans around their principles. The supplied planner establishes personal use; shared calendars and selected-item sharing are requested for collaboration. Specific audience segments remain open.

## Product Purpose

Provide a daily and long-term personal planner with a Principle Alignment Tester, preserving useful planning offline while making opt-in cloud sync and sharing possible.

## Capabilities and Constraints

- Day, week, month, and year planning, including time blocks, tasks, notes, goals, and an archive of Decision Checks.
- Decision Check provides an explicitly labeled local heuristic; it is not a research service or a factual guarantee.
- Local-first storage and a phone-installable PWA; Supabase email accounts and cloud sharing are optional and require user-owned project configuration.
- Private-by-default calendar access, invited-email links, selected-item shares, and revocable read-only public links are required.
- Never expose a Supabase service-role credential in browser code. Public-link reads must return only the content explicitly selected by the owner.
- The app is static-hosted; actual Supabase project creation and external deployment are outside this repository's scope.

## Brand Commitments

The supplied source names the planner “Dayline Principled Planner”; the repository names it “The-Principled-Planner.” Use “The Principled Planner” in the app for consistency with the repository; the final public brand name remains open.

## Evidence on Hand

- User-provided planner attachment: a single-page planner with a date-connected archive, day/week/month/year views, multi-year goals, and a Decision Check pane.
- Repository README describes a daily and long-term personal planner with a Principle Alignment Tester.
- No production Supabase project, user data, email-delivery provider, or deployment target is supplied.

## Product Principles

- Keep personal planning useful without an account or network.
- Make the confidence and limits of a Decision Check clear.
- Private by default; share only the calendar or individual content the owner chooses.
- Do not imply that cloud sync, email delivery, or hosting exists before it is configured.
