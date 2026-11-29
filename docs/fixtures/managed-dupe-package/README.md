# Managed duplicate rule fixture

A tiny first-generation managed package whose only job is to put a **managed duplicate rule** in npc and npc2,
so the Deploy page's Automation panel can be tested against one (the `📦 package` badge on a duplicate rule row,
and what happens when a run is asked to switch a managed duplicate rule off).

DLRS, the package behind `packaged-object-fixture`, ships a managed validation rule but no duplicate rule.

## Contents

- `Dupe_Thing__c` — one custom object, name field only
- matching rule `Dupe_Thing_Name` — exact match on Name
- duplicate rule `Dupe_Thing_Dupes` — Alert on insert and update

No namespace is written in the source: the packaging org adds it.

## Building it

Needs a **separate Developer Edition org** used only for packaging. Registering a namespace is permanent for the
org it is done in, so never do it in npc or npc2.

1. Sign up a new Developer Edition org; authorise it as alias `sftkpkg`.
2. In that org: Setup → Package Manager → Namespace Settings → Edit → register a namespace.
3. Deploy this folder: `sf project deploy start -o sftkpkg` (run from this folder).
4. Setup → Package Manager → New → a managed package holding the object, the matching rule and the duplicate rule.
5. Upload a version (Managed - Beta is enough: a beta installs in Developer Edition orgs).
6. Install the version in npc and npc2: `sf package install -p 04t… -o npc -w 20`, the same for npc2.
7. Seed records: one `Dupe Thing` named `SFTK Managed Dupe A` in npc2, and in npc the same name plus one more.

Removing it: uninstall the package in npc and npc2 (Setup → Installed Packages).
