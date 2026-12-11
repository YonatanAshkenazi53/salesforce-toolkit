# Debug log fixtures

Real FINEST logs of a scratch org (2026-11-30), cut down to the lines that carry structure: the units that open and
close, queries, DML, flow lines, exceptions and the governor-limit summary. The USER_INFO line is left out. Nothing here is
written by hand except `flow-reenters.synthetic.log`, which follows the grammar of the real ones for a case the
scratch org could not be made to produce (a flow started again by its own save, through another object).

- `trigger-reenters.log` — an Apex trigger that updates its own record: it runs six times, five of them inside itself
- `flow-then-trigger.log` — a record-triggered flow whose save fires the same trigger chain
- `exceptions-callout.log` — a loop of method calls, a caught exception, a refused callout, a refused insert, a fatal error
- `flow-reenters.synthetic.log` — flow A saves a Contact, the Contact flow B saves the Account, flow A starts again inside its own save; and a batch of three interviews of one flow, which is not a re-entry
- `replay-finest.synthetic.log` — written by hand to the FINEST grammar for the replay (2026-12-11; no org was at hand): anonymous Apex with a loop of nested calls, a static, a constructor, an insert that fires a trigger, a debug message of two lines, and an exception that unwinds two methods with no METHOD_EXIT line. It keeps its STATEMENT_EXECUTE, VARIABLE_SCOPE_BEGIN and VARIABLE_ASSIGNMENT lines, which the other fixtures had cut
