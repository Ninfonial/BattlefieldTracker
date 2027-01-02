# Battlefield Tracker
Tablet/phone based MTG battlefield tracker for large in person games

Out of the box it tracks the **battlefield only**. Life, commander damage, player counters, mana, phases, library and hand, and the stack are optional: switch on what you want under **Features** in the top bar's **☰**.

> Built primarily for tablets and phones, installed as an app straight from the browser. No account, no store, no ads.

---

## Highlights

- **4 to 8 player fields** in three rows: creatures with planeswalkers at the far right, then artifacts, enchantments and the rest, then lands.
- **Fuzzy card search**: typos are fine. Filter by type, color, subtype or mana value.
- **Tokens and emblems** with quantity, including the tokens a card actually makes.
- **Drag and drop** cards between fields and sections, attach auras and equipment, and stack identical tokens.
- **Automatic effects.** Anthems, keyword grants and tribal bonuses (*"Other Elves you control get +1/+1"*) are applied for you and removed when the source leaves.
- **Color-coded effect badge.** One color per effect: solid for one, half and half for two, color-wheel slices for more.
- **A card strip on every field**: graveyard, exile and command zone as piles you drag cards to and from, plus a hand fan and a library when you switch them on.
- **Large card preview** while you point at a card with a mouse or a stylus, with a list of every keyword the card has now, each with its icon.
- **Commander zone** for up to two commanders, with commander tax.
- **Cards enter as they say**: tapped, with their counters, doubled when something doubles them, and with the tokens they make.
- **What a spell costs now**: discounts and taxes are counted in the symbols above your hand and on your commander.
- **Rules helpers**: zero-toughness deaths, the legend rule (LEG badge), planeswalker loyalty, devotion gods, phasing, monarch.
- **Face-down cards** for morphs and manifests you can't see yet.
- **Select, box-select and right-click** for acting on many cards at once.
- **Undo** for almost everything (the last 10 steps).
- **Optional features** in one menu, all off until you want them.

---

## Install

1. Open the app's web address in **Chrome** on your Android device.
2. Open the Chrome menu and choose **Add to Home screen**.
3. Launch it from your home screen like any other app.

### First launch: download the card list

The first time you open it, the **Card data** window appears.

1. Tap **Download card list** and stay on Wi-Fi until it says *Done*. The download is about 55 MB (Scryfall's Default Cards file, with every printing, so names printed on special printings are known too); about 10 MB is kept on the device.
2. After that, card search works **offline**.

A downloaded **Default Cards** or **Oracle Cards** file (`.jsonl.gz`) can also be loaded from the same window. Oracle Cards is smaller but has no names from other printings.

To refresh later, open **Card data → Update from Scryfall**. Do this once whenever a new version adds a feature that needs fresh card data (the app tells you).

---

## How to play with it

### Set up
- The top bar is one row. **☰** at its right end has Players, Seating, Return to owners, Features and Reset game, and whatever does not fit on a narrower screen.
- Choose **Players** (4 to 8) in **☰**.
- Rename a field with **⋯ → Rename…** in its header. Tapping a player's name shows that field full screen (**9** on the keyboard shows the active player's field).
- **Seating** (☰) matches the screen to your real table: pick seats on the left and right ends and how many sit along the top. Seats are numbered clockwise from the top left.
- **A− / A+** make the cards on the fields smaller or larger so everyone can read them across the table. The hand, library, graveyard, exile and commander zone keep their size.
- **Full screen** (**⛶** in a field's header, or tap the name) puts everything on one bar. **☰** at its right end holds the rest of the top bar.
  - **Follow** moves full screen to whoever's turn it is. You can still look at another player; it moves again at the next turn. Closing full screen switches it off.
  - Card size there is separate from the size with all fields showing. **Auto** picks the largest cards that fit; **A− / A+** (in ☰) set a fixed size.

### Add things
Every field's header is one row: the player's dot and name (♛ on the monarch), life when it fits, then its own buttons. **End turn** shows only on the field whose turn it is. Each field is faintly tinted in its player's colour.

| Button | What it does |
|---|---|
| **+ Card** | Search any card. **Face down** (next to Filters) adds a face-down 2/2. |
| **+ Token** | Search tokens, with a quantity box. |
| **Counters**, **Boost**, **Destroy**, **Exile** | On a PC, beside + Token, for that whole field. They show on every field when there is room on every field; otherwise (and always on a tablet) they are in **⋯**. |
| **⋯** | **Counters…** (on every creature on that field), **Boost all creatures…**, **Become the monarch**, **+ Emblem**, **Phase all out / in**, **Rename…**, **Extra turn**, **Out of the game**, **Away (AFK)** (see *Players who are out*), and under a line **Destroy…** / **Exile…** (the whole field to graveyards or exile). |
| **Untap** | In the strip at the bottom. Untaps all of that player's cards. **Auto** beside it (green when on, one per player) does it by itself as that player's turn starts, as part of End turn. With a card out that limits untapping (Winter Orb, Stasis, Meekstone) nothing untaps by itself and the message names that card; cards you *may choose not to untap* stay tapped. |

### Work with a card
- **Point at a card** with a mouse, or hold a stylus just above it, to see it large on the other side of the screen. Works in windows too. Card backs and face-down cards stay hidden.
- **Double-tap a card** (or double-click) to tap or untap it.
- Every creature shows its power and toughness in the corner; a gold ring means other cards change it. A **Vehicle** shows it only while it is a creature.
- **Crewed** on an enlarged Vehicle makes it an artifact creature until end of turn; tap it again to take that back. You tap the crew yourself.
- **Hexproof** shows now and then as thin veils of light, **shroud** as violet mist, **ward** as two lights circling the card. Gained and lost abilities count.
- **Tap a card** to enlarge it. From there: Tap/Untap, Counters, P/T, Add copy, Attach to…, Phase, Destroy, Exile, Blink, Remove; on a land also Earthbend. **More** has the rest: reminders, notes, face down, Becomes…, Types…, Choose printing…, Set base P/T….
- **Press, hold a moment, then drag** to move a card to another field or section, or onto a pile in the strip.
- **Drop a card on a creature** to attach an aura or equipment. Auras go with their host; equipment stays behind. Dropped on something already attached (say an Aura on a creature's Equipment), it goes on the creature underneath.
- **Attachments are tucked**: the card keeps its size, and each attachment shows as a tab in its color with its name written sideways (cut short) on the card's right edge (along the bottom, name across, when tapped); up to four tabs, the 📎 badge under the name has the count. Another player's Aura or Equipment has a red edge and its owner's dot. Tap a tab or the 📎 badge to list them (point at a row to see the card, tap it to open it, or Detach); drag a tab to pull that card off.
- Identical cards (tokens, lands…) **stack**, up to 5. Tapped copies stay in the stack, turned sideways in front (**⠿ ×5 · 2 tapped**). Double tap a copy to tap or untap it; the handle's menu has *Tap / untap how many…*. Drag the handle to move the whole stack. 11 or more identical tokens or lands become one **×N** tile (tapped ones a second tile).
- Small colored dots show **who owns** a card on someone else's field.

### The card strip
Along the bottom of every field, from left to right: the hand, the library, the graveyard, exile and the command zone. Hand and library show while **Library and hand** is switched on. The strip lies over the field and shows the top part of its cards; scroll the field to bring its last cards clear of it.

- **Drop a card on a pile** to send it there. From the field, the graveyard means *destroy* (indestructible cards ask first). From the hand it is a *discard*. A card always goes to its owner's pile, and that pile lights up.
- **Drag a card out** of the hand, off the top of a pile, or out of an open pile window. Drop an Aura from the hand on a permanent to attach it.
- **Point at** a hand card to lift it and see it large. The symbols above it are **what it costs now**, with discounts (Pearl Medallion, The Wind Crystal, Goblin Warchief) and taxes (Thalia, Grand Arbiter) from every field. A changed number has a green ring when it is cheaper, a red one when it is dearer; the enlarged card says why. Nothing is paid for you.
- **Hand**, **Untap** and **Alerts** sit left of the library: the hand count opens the hand, Alerts the list of that player's *enters* and *dies* alerts.
- **Click the library** to draw a card. **Hold** it for half a second to open it.
- **Click** any other pile or a hand card to open it. **Right-click** a hand card, or the library, for a menu: draw X, look at or move the top X, random card, play with the top card revealed, and more.
- In the **Top X** and **Bottom X** windows, **tick** several cards and move them together: to hand, to the field, graveyard, exile, library top or bottom (in their order, or random). **Right-click** a card there, or in the library window, for the same choices as its enlarged card.
- **☰ List** in the head of the library window (V), the Top X / Bottom X windows, the graveyard and exile switches to a list: one card picture at the top, *Filter by type*, *CMC* and a name filter, then one row per card. Point at a name (mouse or hovering pen) or tap it to show that card at the top; tap the picture to open it; **⋮** (or a right-click) gives the card's choices. Hold a name or the picture and drag it out of the window, as with the cards in the other view. **▦ Cards** switches back. The choice is remembered on this device for all of these windows.
- The lower part of the library card that shows means the *bottom*.
- **Your seat** (under Features) decides whose hand is face up. Pick *Everyone* to see them all.
- While the library is off, a **Remove** slot appears in the strip during a drag.

### Commanders
The last place in the strip is the command zone. Drag a commander out to the field and back, and use **− / +** above it for commander tax. The symbols on the card are what it costs now, tax and discounts included.

### When things die
- **Destroy** sends cards to the owner's graveyard; **Exile** to their exile pile. Both work per card, per field and for the whole table, for everything or only artifacts, creatures, enchantments, lands or **tokens**. Emblems are never affected.
- **Earthbend…** (enlarged card or right-click menu of a land you control, also of an artifact that is a land because of Toph, the First Metalbender) asks for the number: type it, or use − / +. The land becomes a 0/0 creature with haste that is still a land, with that many +1/+1 counters; counter doublers count. It stays that way, and earthbending it again adds counters. When it dies or is exiled, it comes back tapped as a plain land by itself; to hand or library, or as a token copy, it does not. The cards that earthbend do not do it by themselves, because you choose the land. By hand: what some of them add, such as untapping that land.
- **Blink** (**C**) exiles cards and returns them at once, for Displacer Kitten, Brago and the like: untapped, without counters, on their owner's field, and their *enters* abilities happen again. Auras on them go to the graveyard, a token does not come back, a commander comes back to the field. **Blink until end step** (enlarged card or right-click menu) keeps them in exile until the next end step; with the phase tracker that is when you reach End, at the latest when the turn ends. **Blink, other side up** is there for cards that transform. By hand: a counter some of these cards add, and keeping a card you had taken.
- **Remove** deletes a card without a pile (bounced cards, mistakes).
- Tokens vanish when they leave the battlefield, and commanders return to the command zone.
- Open a pile to return cards to any field, move cards between graveyard and exile, or add counters. **Sort** in the window's head shows the cards by type (the default), newest or oldest first, name or mana value; it only changes the view (the pile keeps the order cards arrived in) and is remembered on this device.

### Oops?
Tap **↶ Undo**. The last 10 steps can be undone, including mass destroy, even after closing the app. Quick taps on life or a player counter count as one step.

---

## Cards that move

Cards move to where they go: down to the graveyard, exile or command zone, out of the hand, library, graveyard or exile onto the field, and from the library into the hand, where a drawn card rises and turns over on the way. It goes for buttons, menus and keys as well as for dragging; a card you drag glides on from where you let go. A pile shows its new number once the card has landed. A token fades out as it reaches the pile, and a double-faced card turns over in place. When combat damage is resolved, red claw marks show for 2 seconds on every creature and planeswalker that was dealt damage.

All of this is only for the eye: the game changes at once, you can go on without waiting, and Undo stops whatever is still moving. With *reduce motion* on in the device's settings nothing moves and the claw marks only fade.

## Selecting many cards

**Touch**
1. Tap **Select** in the top bar. Tap cards to pick them, or tap a section heading to pick the whole section.
2. Use the bar at the bottom: Tap/Untap, Phase, Counters, Destroy, Exile, Move to…, Remove.
3. Turn on **Box** to draw a selection box with one finger. Turn it off to scroll.
4. Tap **Done** when finished.

**Mouse**
- **Drag on empty space** to draw a box.
- **Ctrl/Shift-click** adds or removes single cards.
- **Right-click** a card for a menu with the same actions.
- **Esc** clears the selection.
- **Press and drag a selected card** to move the whole selection.

**Keyboard** (acts on the card under the mouse, or on the whole selection; off while typing or with a window open). The full list is in the app: press **I**, or **Features → Keyboard shortcuts**.

| Key | Action | Key | Action |
|---|---|---|---|
| **Space** | End turn | **J** | Counters window |
| **T** | Tap / untap | **+** / **-** | Add a +1/+1 / -1/-1 counter |
| **X** | Make a token copy | **Ctrl+1 / Ctrl+3** | All counters up / down one |
| **G** | To graveyard | **Ctrl+2** | Double all counters |
| **E** | To exile | **Alt+1 / Alt+3** | Power up / down |
| **C** | Blink: exile, then return | **Alt+2 / Alt+4** | Toughness up / down |
| **R** | Remove | **O** | Flip a coin |
| **Z** | Turn face down / up | **Ctrl+Z / Ctrl+Y** | Undo / Redo |
| **F** | Flip a double-faced card | **W** | Draw lines |
| **U** | Untap all, active player | **Ctrl+A** | Select all |
| **N** | Create a token | **[ / ]** | Smaller / bigger cards |
| **1 – 8 / 9 / 0** | One player full size / the active player / all | **M** | Open / fold the active player's mana tracker ¹ |
| **Shift+G / Shift+E** | View graveyard / exile | **I** | List of shortcuts |
| **Y** | Full screen follows the active player | **K** | Send to the stack ¹ |
| **Q** | Next phase ¹ | | |
| **D / S / V / P** | Draw, shuffle, view library, look at the top ¹ | **H / L / B** | To hand, library top, library bottom ¹ |

¹ Only while that feature is switched on.

G, E, H, L, B and K also work over a card in your hand and over the top card of a graveyard or exile pile.

---

## Features you can switch on

**Features** in the top bar's **☰** holds every switch. Off hides a feature and keeps what it holds.

| Feature | What it adds |
|---|---|
| **Life totals** | Starts at 40. − / + on each field; tap the number to change it by more or set it. |
| **Add / Subtract life** | With Life totals on, the same tray starts with two boxes, Add and Subtract, and Submit (Enter works too). Both can be filled in; it is one Undo step. |
| **Commander damage** | In the tray under the life total (the small tab with an arrow), grouped by the player it came from, one row per commander, red at 21. It also lowers life while Life totals is on. |
| **Player counters** | Poison (red at 10), energy, experience, rad and tickets, in the same tray. Open the tray with the tab under the life total (with Life totals off: the small tray button in its place). |
| **Mana tracker** | A column of colored circles floating above each player's commander zone, one per color (W U B R G C) with the amount in it: tap **+** on its right to add one, **−** on its left to take one away. The thin bar under the column folds it away and opens it again (remembered on this device). Empties when the turn ends. Not part of Undo. |
| **Full phase tracker** | A pill in the top bar shows the current step (e.g. *Main 1 ▾*) and *Next ▸*. Tap the step name to open the full bar: Untap, Upkeep, Draw, Main 1, Combat (Attack, Block, Damage), Main 2, End. Tap *Combat* to go to Attack, or tap a step to go straight to it; picking a step or ▴ closes the bar. |
| **Library and hand** | Paste a deck list (Moxfield and Archidekt exports work; names printed on special printings, such as *Shadowbringers* for Dovin's Veto, are found too, and those cards show as printed: the Shadowbringers picture on the field, with *Dovin's Veto* in small type on the enlarged card. Adding *Shadowbringers* with + Card does the same. Rules, legends and commander damage still go by the real card). A line that is still not found can be fixed in the check window: *Use* the guess, or *Find…* any card. The match is remembered on this device for the next import; **Card data → Names you matched by hand** lists them, with ✕ to forget one. Then draw, search, shuffle, look at the top or bottom, and mulligan. Once you keep a hand (and put back any cards the rule asks for), the hand window closes. Pick the mulligan rule when you reset the game or before an opening hand: *first free, then one fewer card each*; *unlimited free*; or *unlimited free, draw 10, return 3* (the 3 are shuffled in). |
| **The stack** | **K** sends the card under the mouse: a spell from the hand, a commander, or an ability of a card on the field. For anyone else's spell use *+ Card → To the stack*. A small window opens; *Resolve* takes the newest one: a permanent goes to the field, anything else to the graveyard. Close the window and the *Stack* button brings it back. Both go away when the stack is empty. |

Life and counters sit in the field's header when there is room for all of it, otherwise in a row below it.

In the same menu: **Flip a coin** and **Roll dice** (d6 or d20, as many as you like; up to five spin or tumble on screen and every result is written underneath, with the last three flips or rolls listed in the window; a natural 20 or 1 is highlighted; with reduce motion on the result shows straight away), **Match history** (games are saved when you reset), **Keyboard shortcuts**, **Scryfall log** (each time Scryfall asked the app to slow down; those lines, with the kind of lookup and the card, are also sent to the maker of the app) and **Clear lines**.

Always there:

- **Untap** on every field. Cards noted *Doesn't untap*, and cards whose text says so, stay tapped. A stun counter comes off instead.
- **Card text** and **Rulings** on the enlarged card. Rulings need internet the first time; after that they are kept on the device.
- A card picture that has not loaded shows as a **text card**: name, cost, type, rules text and power/toughness, from the card data on your device. The app asks for a missing picture again by itself for about five minutes, and when the connection returns or you open or point at that card.
- **More → Choose printing…** picks another picture from Scryfall for every copy of that card. Needs internet.
- **Lines** (**W**) go from every selected card, or the one under the mouse, to the card you click next. Click a player's field to point at that player: the line ends at their life total (or their name when life totals are off). Lines are curved, so two cards pointing at each other get two separate arcs. **Click a line to select it** (it turns red and the others fade), **click it again to remove it**; a click on an empty place lets go. *Clear lines* removes them all. An end that is scrolled out of sight stops at the edge of its field. They go when the turn ends.

---

## Turns

- **End turn** on the active player's field passes the turn. **Clockwise** beside the turn counter reverses the turn order; it then says **Reversed**, in gold.
- **Extra turn** in a field's **⋯** menu gives that player the turn after this one. The one added last goes first, then the normal order goes on. An extra turn is not a new round.
- **UP / DRAW / M1 / COM / M2 / END** chips appear only when a card has something for that player's upkeep, draw step, first main phase, combat, second main phase or end step. Tap one to see the cards. You never have to step through phases; End turn stops only for end step reminders, once, and again in the same turn only when a new one came. Every end step reminder has a box under **Do not remind me**: ticked, that card's reminder no longer stops you on your turns (it stays in the list, dimmed, at the bottom; untick it there, also from the **END** chip). A reminder that is new in the list is marked *New*, and another copy, or the same card when it comes back, reminds you again. Reset game clears the ticks.
- **Whose turn:** *your end step* reminds only on the turns of the card's controller, *each end step* on everybody's, *each opponent's upkeep* on the others'.
- **“If …” in a reminder:** a card that asks for something (*At the beginning of each end step, if you gained life this turn, …*) reminds only when that is met, and the list says why: *✓ Ben gained 5 life this turn*. The app goes by what was entered in it: life changed, cards drawn, discarded, that came, left, died, were sacrificed or attacked this turn, and what is on the field, in graveyards and in hands. So enter life gained at the table before you press End turn. When the app cannot know (spells cast, or a feature that is switched off, such as Life totals), the reminder always shows. Upkeep and draw step reminders are checked once, as the turn starts.
- With the phase tracker on, **Attack** shows start of combat and attack reminders (with Apply and Pick attackers), **Damage** shows combat damage reminders, and **Block** shows none. **COM** still lists all of them.
- Cards with a reminder get a **yellow halo** when that step is reached. With the phase tracker off, that is: upkeep as the turn starts, the end step when its reminders are shown, any other when you open its chip. Draw step reminders are then announced together with the upkeep ones.
- **Combat with lines** (phase tracker on):
  - **Attack:** draw a line (**W**, or *Draw line…*) from your creature to a player's field or a planeswalker. It attacks and taps (not with vigilance). A tapped or just-arrived creature gives a warning.
    Creatures that attack the same player or planeswalker join into one thick arrow in that player's color, with their number on it.
  - **Block:** draw a line from a defending creature to an attacker. A block is one dashed line with its bar at the attacker; a blocked attacker leaves the thick arrow, unless it has trample; flying, menace and *can't be blocked* give a warning.
  - **Warnings** come up large and amber at the top, with a ring around the cards they are about, and stay for 6 seconds or until you tap them. The attack or block still stands; **Take back** undoes it.
  - **One fight at a time:** point at a card, a life total or a line and only its lines stay, the others fade. With a finger: tap a line or a number.
  - **Damage:** a thick arrow shows the damage that gets through, and beside each card in a block stands the damage it takes (first strike / double strike, trample, deathtouch count). With several blockers or trample, tap the dashed number to assign the damage by hand; when an attacker without trample has two or more blockers, an **Assign damage** button shows beside Next as well.
  - **Resolve damage** (Next in the Damage step): when a blocked creature with trample has a choice, the **Assign damage** window comes first, already filled in: lethal damage to each blocker, the rest to the player. Change it with − / +, **All here** (everything on one blocker) or **Extra to …** (the filled-in split again), or just accept it. It warns when a blocker gets less than lethal while damage tramples over. Then: life (with Life totals on), commander damage (with Commander damage on), loyalty, damage marked on creatures (💥), lifelink. One Undo step. Creatures and planeswalkers with lethal damage are listed with **Destroy**; nothing is moved by itself. **Damage doublers** count: Mjölnir, Hammer of Thor, Furnace of Rath, Gratuitous Violence, Fiery Emancipation (×3) and others multiply combat damage, two of them together ×4. Damage is assigned first and multiplied after, so the Assign damage window shows “deals ×2”. **Prevented damage** shows as 0 and does nothing else either: Iroas, Dolmen Gate, Fog Bank, Glacial Chasm, a part of it with Urza's Armor or Guardian Seraph, and protection (*protection from red*). Lethal damage still has to be assigned to a protected blocker. Leyline of Punishment, Questing Beast and others that say damage can't be prevented count too. By hand: Fog and other effects of one turn, and cards that do something with the prevented damage (Vigor). Creatures stop counting as attacking or blocking then, so a bonus like The Muckslinger Gang's is back in Main 2.
  - **Infect, wither and toxic**: infect gives players poison instead of taking life, infect and wither put -1/-1 counters on creatures, toxic adds its poison to the damage. The line then reads *☠ 3* or *3 ☠1*. Poison is not life lost. If Player counters is off, the first poison switches it on.
  - A creature that deals combat damage to the **monarch** makes its controller the monarch.
  - Click a combat line twice to take that attack or block back (the first click only selects it; a thick arrow is never removed as a whole). Marked damage clears when the turn ends, and so does **💥 damage this turn**: a number beside each player's life total for what that player lost this turn. Tap it for the creatures that did it (life and commander damage taken off by hand count too). Mark damage by hand in the enlarged card.
- **Wound Reflection, Archfiend of Despair** and cards like them have **Apply** in the End step window, with what each opponent loses. Apply them one after the other: 10 life lost becomes 20, then 40.
- **Apply** is also there for reminders with nothing to choose: named tokens (Sandwurm Convergence), fixed life (Dogged Pursuit) and +1/+1 counters without a target, in the lists of every step. Once per card and turn. Targets, choices, X, copies and drawing stay yours.
- **COM** lists start of combat, attack and combat damage abilities. **Apply** gives simple "until end of turn" boosts to the right creatures. **Pick attackers** appears when a card cares who attacks.
- **Boosts** and **notes** can last until end of turn, until a player's next turn, or until removed. A boost that lasts until removed is listed on the enlarged card with ✕ to take it off.
- A card moved to another field can be set to go back **at end of turn**.
- In the **Log**, tap a line to go back to that point.

---

## Players who are out

**⋯ → Out of the game** or **Away (AFK)** works like phasing out a whole player. Nothing is removed: their cards, and everything on their field, count as not there, their turns are skipped, nobody can attack them, and *each opponent* leaves them out. The field is dimmed and says **OUT** or **AWAY**. **⋯ → Back in the game** brings everything back as it was.

- A player goes **out by themselves** at 0 or less life, 10 poison or 21 damage from one commander, as far as those features are on. When you tap the life down by hand the app waits three seconds first. Undo brings them back.
- Cards that keep a player in the game count: Platinum Angel and Herald of Eternal Dawn against everything, Phyrexian Unlife, Pact Weapon and Lich only against 0 or less life. Worship and Ali from Cairo keep combat damage from going below 1. With Exquisite Archangel and the like the app tells you, and you do the rest. Effects of one turn (Angel's Grace) it cannot see: use **Back in the game**.
- If your card is on the field of a player who is out, **Take back** on the enlarged card returns it. It does not count as entering.
- A card they had exiled *until this leaves the battlefield* stays exiled. Put it back by hand from the exile pile.
- When only one player is left, **Reset game** has the winner filled in for the match history.

---

## Smart helpers

| Feature | What you see |
|---|---|
| **T badge** (top of a card) | The card is a token, or a token copy. Attached tokens have it at the start of their tab. |
| **Effect badge** (bottom left of a card) | Effects from other cards. Tap the card to see each effect, its color and its source. |
| **Enters tapped** | Cards that say so come in tapped, also because of another card (Authority of the Consuls, Kismet). *"Unless you control …"* is checked on the field. A land that asks you to pay life or reveal a card comes in untapped: tap it yourself if you don't pay. |
| **Enters with counters** | Fixed numbers are put on by the app, Vanishing, Fading and Modular too. X, *for each* and *if* are yours to add. |
| **Tokens of their own** | A card that says *When this enters, create …* makes its tokens by itself, from the first time, without an alert: Goblin Instigator, Siege-Gang Commander, landfall like Sapling Nursery. *Dies* abilities do the same (Doomed Traveler). *“If you control another Elf”* and the like is checked first: not met, no tokens; when the app cannot know (kicked), you get an alert instead. Still yours: *you may*, X and *for each*, copies, a choice, several different tokens at once. |
| **Loops** | When what the app does by itself sets itself off again, it runs once, stops and asks how many more times, with what one round does. **Run** does that many (at most 100, or 500 new cards) as one Undo step and does not ask again; **Stop here** leaves it. Something that happens only once never asks. |
| **Doublers** | Doubling Season, Parallel Lives, Hardened Scales, Chatterfang and others count for the counters a card enters with, a planeswalker's starting loyalty, and the tokens you add with a card's own **Makes** or **Copies** button. A card that adds a token to others (Stridehangar Automaton's Thopter, Chatterfang's Squirrels) does not add another one to the token made with its own button. What you type under **+ Token** or tap on a counter stays as you entered it. **Life gain** the same way: The Wind Crystal, Rhox Faithmender, Leyline of Hope and others count for lifelink, *Always do it* and *Apply*; life you enter yourself stays as typed. |
| **Sagas** | A chapter badge (*II / III*, gold on the last one). A lore counter comes as it enters and in each of your first main phases (without the phase tracker: as your turn starts). The **M1** chip shows the chapter's text. After the last chapter, sacrifice or flip it yourself. |
| **Alerts** | When something enters or dies and a card cares, a box comes up at the top of the field of the player whose card it is (*Soul Warden saw Grizzly Bears enter*, or *Elvish Visionary: ETB* for its own ability). It closes after 12 seconds, or when you tap it anywhere beside its buttons. The **Alerts** button under Untap lists that player's last 50, newest first, with the number that is new; tap a line to open the card. Reminders for a step use the same box, on the active player's field, but are not in the list. |
| **Always do it** | A button on an *enters* or *dies* alert whose effect is fixed: life for you, life from each opponent, or a +1/+1 counter on the card itself (Soul Warden, Zulaport Cutthroat, Champion of the Parish). It is done at once, and from then on without an alert, with a line in the log. Remembered on this device; the enlarged card has a tick to stop it. Tokens need no button: see *Tokens of their own*. |
| **Undying, persist** | The creature comes back by itself with its counter. Commanders go to the command zone as always. |
| **Exalted** | When exactly one creature attacks, it gets its +1/+1 as you leave the Attack step (without the phase tracker: after Pick attackers). |
| **Exile it instead** | With Rest in Peace, Leyline of the Void, Dauthi Voidwalker and others, cards go to exile instead of the graveyard: destroyed, discarded, milled or from the stack. A creature exiled this way did not die, so it gives no "dies" alerts. |
| **Zero toughness** | A creature that reaches 0 toughness goes to the graveyard, with a message and Undo. Cards with printed 0 toughness (they enter with counters) are left for you to handle. |
| **Legend rule** | A red **LEG** badge appears on duplicate legendary permanents. Tick **Not a legendary** for copies that aren't legendary, or tap **Keep this one**. Cards like Mirror Gallery switch it off. |
| **Loyalty and defense** | Planeswalkers and battles start at their printed number, with a +/- stepper. Red at 0. |
| **Devotion gods** | Thassa, Purphoros and friends switch between creature and enchantment on their own. |
| **Phasing** | Phased cards are dimmed, give no effects, and are skipped by mass destroy and exile. Attachments phase with their host. |
| **Monarch** | Set it in a field's **⋯** menu; a ♛ shows beside the name. Only one at a time. It moves by itself when a creature deals combat damage to the monarch and when a card that makes you the monarch enters. |
| **Face-down cards** | A 2/2 with no name. **Turn face up** when revealed; if it dies unseen, you are asked what it was (or Skip). |
| **Token copies** | Helm of the Host and Splinter Twin copy the creature they are attached to; Kiki-Jiki style cards let you pick which creature to copy. |
| **Becoming a copy** | Open a card, **More → Becomes… → Copy of**, and pick a creature. The blue badge on the card is its real name. It keeps its counters and attachments, and **Stop copying** or leaving the field gives back the real card. |
| **Types from other cards** | *“Nontoken artifacts you control are lands in addition to their other types”* (Toph), Arcane Adaptation, Conspiracy, Blood Moon, Urborg, March of the Machines, Opalescence, Song of the Dryads, Darksteel Mutation and about 180 more: the card is what they say, for everything the app does (lords, landfall, Destroy lands, combat). The enlarged card shows the type line as it is now and why. A card stays in its own row and moves only when it becomes a creature or stops being one, or when its types are replaced (Song of the Dryads: to the lands, and back when the Aura leaves). A land that becomes a basic land type loses its own abilities. When several of them meet, the app follows the order of the rules. By hand: colors, effects that happen once or for a time, cards in hand, library and graveyard, and taking an Equipment off when it becomes a creature. |
| **Types by hand** | **More → Types…** (or the right-click menu) adds card types or creature types to a card, or replaces them, until end of turn or until you remove them with ✕ on the enlarged card. For Karn, Silver Golem and whatever the app does not read. Its size is under **Set base P/T…**. |
| **Becoming a token** | For *“becomes a Treasure”*, *“becomes a Food”*, *“becomes a 3/3 Elk”*: **More → Becomes… → Token**, and search for the token (the ones used in this game are listed first). The card takes the token's name, type, size, picture and abilities, but stays your card: it keeps its counters and attachments, shows its real name on the blue badge, and goes to the graveyard as itself. No token is created, so nothing “enters” and token doublers don't count. **Change back** gives back the real card. |
| **Keyword list** | Point at a card on the battlefield: beside the large picture stands a see-through box with every keyword the card has right now, printed or given by another card, a boost or a copy, without those it lost. No keywords, no box. *“Can't be blocked”* counts as a keyword too, on the card itself (Invisible Stalker) and when another card gives it (Whispersilk Cloak); for one turn, use **Boost**. “Can't be blocked by …”, “except by …” and “unless …” stay under Check by hand. |
| **Copies that keep something** | Cards that say *“except it has this ability”* (Artisan of Forms, Cryptoplasm, Thespian's Stage, Lazav, Volrath and others), Taskmaster, Mercenary Mimic and Absorbing Man have a **Copy a …** button of their own, on the enlarged card and in the reminder list. It offers what the text allows: a creature, land, artifact, any permanent, a card in a graveyard. The copy keeps what the card says: the ability with its reminder, its name, legendary, size and keywords. *“Until your next turn”* ends by itself as that turn starts, *“until end of turn”* at End turn. Pointing at such a copy shows, beside the large preview, a small box with its real name and what it also has. Costs, targets, and exiling the copied card stay yours. |

---

## Good to know

- Your game is **saved automatically** on the device.
- Lowering the **Players** count keeps the hidden players' cards; raise it again to bring them back.
- Automatic effects cover common wording: "Other/All … you control get +N/+M", keyword grants, equipment and auras, "as long as" conditions the board can check, "for each" counting (cards in graveyards and in exile too: Umbris, Fear Manifest), and bonuses from the graveyard (Anger). Targeted and activated abilities are deliberately ignored. Anything ongoing that could not be read is listed under **Triggers → Check by hand**.
- Counters on cards in a pile are lost if the card changes zone, as in the real rules.
- **Reset game** clears the board. It can keep commanders, keep and reshuffle imported decks, and save the game to the match history.


---

## Under the hood

- Vanilla JavaScript, no frameworks, no dependencies.
- Card data comes from the [Scryfall](https://scryfall.com) bulk data and is stored on your device in IndexedDB. Card images are loaded from Scryfall as needed and kept for offline use once shown.
- Lookups on Scryfall (art, printings, rulings, tokens) go out one at a time, about one a second, and their answers are kept on the device.
- Rules text is parsed once at import into compact rules; effects are recomputed every time the board is drawn, so they can never go stale.

## Credits and legal

Battlefield Tracker is an unofficial fan tool. It is not produced, endorsed or supported by Wizards of the Coast. Magic: The Gathering and its card names and images are property of Wizards of the Coast LLC. Card data and images are provided by [Scryfall](https://scryfall.com). The keyword icons are from the [Mana font](https://mana.andrewgioia.com) by Andrew Gioia, licensed under the [SIL Open Font License 1.1](http://scripts.sil.org/OFL); the full text is in the Card data window.

