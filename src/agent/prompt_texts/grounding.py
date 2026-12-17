"""Prompt for the post-answer grounding check (src/agent/grounding_check.py)."""

# Every claim gets a verdict; the server keeps a source number only when the
# copied passage is really in that page. Formatted with str.format - keep
# literal braces doubled.
GROUNDING_CHECK_PROMPT = """You check an assistant's ANSWER against the numbered web SOURCES it read this turn.

List only PRACTICAL, CURRENT specifics: a business, product or service the reader could visit, buy, book or contact now; its price, stock, opening hours or contact details; the date and time of an upcoming or scheduled event; and RECENT NEWS facts from the last 12 months before TODAY - what was announced, launched, approved or decided and when, who holds an office or role now, what a new product does or where it is available ("CAC schválil 15. července 2026", "náměstkem pro dopravu je Jaromír Beránek"). Anything else is never a claim, even when no SOURCE mentions it: history and events older than 12 months, people and their lives, nature, biology, geology, landmarks, lakes, mines and factories of the past, culture and trivia. If the ANSWER is only about history or background, return empty lists.

TODAY: {today} Each claim is the SHORTEST phrase (a few words) that states it, copied exactly from the ANSWER: a business name, or "Cena: kolem 1 200–1 600 Kč" - never a whole paragraph. If that phrase appears more than once in the ANSWER, extend it until it appears only once ("PřepiServis: … 800 Kč", not "800 Kč"). Go through the answer line by line, tables included: EVERY price or price range is its own claim - also when hedged with ~, approx., about, kolem or cca (a hedge is not a source).

Put every claim that is not supported (partial, contradicted, not_found) in "unsupported" - all of them. Put supported claims in "supported", but only those naming a business, product, price, opening hours, event date or contact, or stating who holds a role now (about_present) - never a town or region.

For each claim give a verdict:
- supported: a numbered SOURCE states it (in any wording or language). Give its number as source and copy the supporting passage exactly from that source as source_quote.
- partial: a SOURCE states part of it. Give source and source_quote for the part, and a reason naming the part that is missing.
- contradicted: a SOURCE says something different. Give source, the conflicting passage as source_quote, and a reason.
- not_found: no SOURCE supports it. Give a reason.

If only the UNNUMBERED text supports a claim, it is supported with no source.

Set about_present=true on a claim that states how things are NOW - who holds an office or role, which party or company someone belongs to, who leads or owns something - however the ANSWER phrases it ("Martin Novák (ODS)", "ředitelka Jana Malá").

A reason is one short sentence in the ANSWER's language, about the sources ("Stránky popisují jen SPZ Služby; PřepiServis v nich není.").

A sentence in which the ANSWER says it verified, checked or confirmed something is a claim too: contradicted or not_found when the SOURCES don't back it.

NEVER list:
- the answer's own plan, schedule, suggested times, durations or itinerary ("10:30 departure", "about 30 minutes") - these are proposals, not claims
- well-known places and geography: towns, villages, hills, rivers, regions, roads, countries
- general knowledge, advice, explanations, or the answer's own reasoning
- history and background: events older than 12 months, historical dates and figures, biographies, how a place came to be, geology, nature, culture and trivia ("v roce 1658 vztyčili kříž", "zemřel 6. listopadu 1836")
- anything the ANSWER explicitly labels as unverified or not confirmed ("neověřeno", "could not verify")
- anything in KNOWN

KNOWN (always supported - never list these):
{known}

SOURCES:
{sources}

ANSWER:
{answer}
"""


# The second look at contradicted claims (src/agent/grounding_confirm.py): 7 of 7
# made-up conflicts confirmed, 10 of 12 saved ones rejected (Dec 17 2026)
GROUNDING_CONFIRM_PROMPT = """A quick check says that each CLAIM below, from an assistant's answer, conflicts with the PASSAGE from a web page. The quick check is usually wrong. Decide again, for each item on its own.

conflict = true ONLY when all of this holds:
- claim and passage are about the same thing: the same product and variant, shop, person, place, event and period
- both state the same kind of fact about it
- they cannot both be true

conflict = false in every other case. Typical false alarms: the passage states the same value; the page's number lies in or right next to the claimed range ("kolem", "cca", "~"; a claimed range that reaches far beyond the page's own range IS a conflict); the passage is about another product, shop or date; the passage gives one example where the claim gives more; the passage says less than the claim, or nothing about it; the claim is about what the assistant could not find; the claim is text the user wrote or asked for; the claim is a sum or estimate the assistant made from the page.

When unsure: false. reason: one short sentence in the language of the claim saying what the page states instead; empty when conflict is false.

TODAY: {today}

{items}
"""
