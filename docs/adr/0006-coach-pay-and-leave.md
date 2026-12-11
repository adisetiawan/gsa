# 0006 — Coach pay and leave

- Status: Accepted
- Date: 2026-12-11

## Decision

### Pay

- **Rates:** each coach can have an hourly rate per class type. If a coach has no rate for a class type, the club default rate for that class type is used. Only the owner manages rates.
- **Hours** are the scheduled duration of each `completed` session the coach is assigned to. There is no clock-in. Cancelled sessions count zero.
- **When a session is completed**, a `coach_session_pay` row is written for each assigned coach, holding the hours, the rate used, and the amount. Later rate changes never change these rows. If staff reopen and edit a completed session, its rows are recalculated.
- **Weekly report** (Monday–Sunday, club timezone): for each coach, total hours and total earnings, broken down by class type. Admins can view and export it as CSV.
- **Weekly coach summary:** a job sends each coach their own totals by WhatsApp on Monday morning.
- **Payouts happen outside the app.** The report is the output; the app keeps no payout ledger.

### Leave

- **A leave notice** covers a single day, a range of days, or an hour range on one day, with a reason. It needs no approval and takes effect when submitted.
- **When a notice is submitted**, staff get a WhatsApp alert. Every overlapping session the coach is assigned to is flagged **needs cover** on the dashboard and in the week view. The flag clears when staff reassign coaches or cancel the session.
- **A coach on leave** stays on the session until staff act, but is excluded from pay calculation for any session that overlaps their leave.
- **Coaches can withdraw a future leave notice**, which clears its flags.
