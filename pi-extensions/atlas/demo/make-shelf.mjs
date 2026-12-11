#!/usr/bin/env node
// Creates a small made-up Next.js app ("Shelf": neighbours lend each other books) with a few weeks of git
// history, so Atlas has something public to map. Usage: node demo/make-shelf.mjs <empty dir>
import { mkdirSync, writeFileSync, existsSync, readdirSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = process.argv[2];
if (!dir) { console.error("usage: node make-shelf.mjs <empty dir>"); process.exit(1); }
if (existsSync(dir) && readdirSync(dir).length) { console.error(dir + " is not empty"); process.exit(1); }
mkdirSync(dir, { recursive: true });

const files = {};
const put = (path, text) => { files[path] = text; const p = join(dir, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
// A source file: an opening comment, imports, then body lines.
const src = (path, about, imports = [], body = []) => put(path,
  `/** ${about} */\n` + imports.map((i) => i + ";").join("\n") + (imports.length ? "\n\n" : "") + body.join("\n") + "\n");
const add = (path, ...lines) => put(path, files[path] + lines.join("\n") + "\n");

const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] }).toString();
const day0 = Date.parse("2026-11-02T10:00:00Z");
let n = 0;
const commit = (msg, days) => {
  git("add", "-A");
  const when = new Date(day0 + days * 864e5 + (n++ % 5) * 37 * 6e4).toISOString();
  execFileSync("git", ["commit", "-q", "-m", msg], { cwd: dir, env: { ...process.env,
    GIT_AUTHOR_NAME: "Sam Rivera", GIT_AUTHOR_EMAIL: "sam@example.com", GIT_AUTHOR_DATE: when,
    GIT_COMMITTER_NAME: "Sam Rivera", GIT_COMMITTER_EMAIL: "sam@example.com", GIT_COMMITTER_DATE: when } });
};

git("init", "-q", "-b", "main");

// 1. Scaffold
put("package.json", JSON.stringify({ name: "shelf", private: true, scripts: { dev: "next dev" },
  dependencies: { next: "15.0.0", react: "19.0.0", "drizzle-orm": "0.36.0", postgres: "3.4.0" } }, null, 2) + "\n");
put("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, jsx: "preserve", paths: { "@/*": ["./*"] } } }, null, 2) + "\n");
put(".gitignore", "node_modules\n.next\n");
src("db/schema.ts", "Tables: members and the books they own.", ['import { pgTable, text, integer, timestamp, boolean } from "drizzle-orm/pg-core"'], [
  'export const members = pgTable("members", {', '  id: integer("id").primaryKey(),', '  email: text("email").notNull(),', '  name: text("name"),', '  postcode: text("postcode"),', '});', '',
  'export const books = pgTable("books", {', '  id: integer("id").primaryKey(),', '  ownerId: integer("owner_id").references(() => members.id),', '  isbn: text("isbn"),', '  title: text("title").notNull(),', '  available: boolean("available").default(true),', '});']);
src("db/index.ts", "One Postgres client for the whole app.", ['import { drizzle } from "drizzle-orm/postgres-js"', 'import postgres from "postgres"'], ['export const db = drizzle(postgres(process.env.DATABASE_URL!));']);
src("lib/dates.ts", "Date helpers: due dates, days left.", [], ['export const addDays = (d: Date, n: number) => new Date(+d + n * 864e5);', 'export const daysLeft = (due: Date) => Math.ceil((+due - Date.now()) / 864e5);']);
src("lib/validate.ts", "Small input checks shared by forms.", [], ['export const isEmail = (s: string) => /.+@.+\\..+/.test(s);', 'export const isIsbn = (s: string) => /^\\d{10}(\\d{3})?$/.test(s);']);
src("components/Nav.tsx", "Top navigation bar.", [], ['export function Nav() { return <nav><a href="/">Shelf</a> <a href="/search">Search</a> <a href="/loans">Loans</a></nav>; }']);
src("components/Button.tsx", "The one button style.", [], ['export function Button(p: { children: React.ReactNode }) { return <button className="btn">{p.children}</button>; }']);
src("app/layout.tsx", "Page frame with navigation.", ['import { Nav } from "@/components/Nav"'], ['export default function Layout({ children }: { children: React.ReactNode }) {', '  return <html><body><Nav />{children}</body></html>;', '}']);
src("app/page.tsx", "Home: recently added books near you.", ['import { db } from "@/db"', 'import { books } from "@/db/schema"'], ['export default async function Home() {', '  const latest = await db.select().from(books).limit(12);', '  return <main>{latest.map((b) => <p key={b.id}>{b.title}</p>)}</main>;', '}']);
commit("Scaffold Shelf: layout, home page, members and books", 0);

// 2. Catalog
src("lib/catalog/openlibrary.ts", "Looks up titles and covers on Open Library.", [], ['export async function lookup(isbn: string) {', '  const r = await fetch(`https://openlibrary.org/isbn/${isbn}.json`);', '  return r.ok ? r.json() : null;', '}']);
src("lib/catalog/search.ts", "Finds books by title, author or ISBN.", ['import { db } from "@/db"', 'import { books } from "@/db/schema"', 'import { ilike } from "drizzle-orm"', 'import { isIsbn } from "@/lib/validate"'], ['export async function search(q: string) {', '  if (isIsbn(q)) return db.select().from(books).where(ilike(books.isbn, q));', '  return db.select().from(books).where(ilike(books.title, `%${q}%`));', '}']);
src("components/BookCard.tsx", "A book's cover, title and owner.", [], ['export function BookCard(p: { title: string; cover?: string }) { return <article><img src={p.cover} alt="" /><h3>{p.title}</h3></article>; }']);
src("app/search/page.tsx", "Search results page.", ['import { search } from "@/lib/catalog/search"', 'import { BookCard } from "@/components/BookCard"'], ['export default async function Search({ searchParams }: { searchParams: { q?: string } }) {', '  const hits = await search(searchParams.q ?? "");', '  return <main>{hits.map((b) => <BookCard key={b.id} title={b.title} />)}</main>;', '}']);
src("app/books/[id]/page.tsx", "One book: details and who has it.", ['import { db } from "@/db"', 'import { books } from "@/db/schema"', 'import { eq } from "drizzle-orm"', 'import { lookup } from "@/lib/catalog/openlibrary"', 'import { BookCard } from "@/components/BookCard"'], ['export default async function Book({ params }: { params: { id: string } }) {', '  const [b] = await db.select().from(books).where(eq(books.id, +params.id));', '  const info = b.isbn ? await lookup(b.isbn) : null;', '  return <main><BookCard title={b.title} cover={info?.cover} /></main>;', '}']);
commit("Catalog: search and book pages with Open Library covers", 2);

// 3. Sign-in
put("package.json", files["package.json"].replace('"postgres": "3.4.0"', '"postgres": "3.4.0",\n    "resend": "4.0.0"'));
src("lib/notify/send.ts", "Sends one email through Resend.", ['import { Resend } from "resend"'], ['const resend = new Resend(process.env.RESEND_API_KEY);', 'export const send = (to: string, subject: string, html: string) => resend.emails.send({ from: "Shelf <hi@shelf.example>", to, subject, html });']);
src("emails/magic-link.tsx", "Email with a one-time sign-in link.", [], ['export const magicLink = (url: string) => `<p><a href="${url}">Sign in to Shelf</a></p>`;']);
src("lib/auth/magic-link.ts", "Creates and checks one-time sign-in links.", ['import { send } from "@/lib/notify/send"', 'import { magicLink } from "@/emails/magic-link"', 'import { isEmail } from "@/lib/validate"'], ['export async function emailLink(email: string) {', '  if (!isEmail(email)) throw new Error("bad email");', '  await send(email, "Your Shelf link", magicLink("https://shelf.example/login?t=…"));', '}']);
src("lib/auth/session.ts", "Reads the signed-in member from the cookie.", ['import { cookies } from "next/headers"'], ['export async function member() { return (await cookies()).get("m")?.value ?? null; }']);
src("middleware.ts", "Sends signed-out visitors to the login page.", ['import { NextResponse, type NextRequest } from "next/server"'], ['export function middleware(req: NextRequest) {', '  return req.cookies.get("m") ? NextResponse.next() : NextResponse.redirect(new URL("/login", req.url));', '}', 'export const config = { matcher: ["/loans/:path*", "/me/:path*", "/admin/:path*"] };']);
src("app/login/page.tsx", "Email form that sends a sign-in link.", ['import { emailLink } from "@/lib/auth/magic-link"', 'import { Button } from "@/components/Button"'], ['export default function Login() {', '  async function go(f: FormData) { "use server"; await emailLink(String(f.get("email"))); }', '  return <form action={go}><input name="email" /><Button>Send link</Button></form>;', '}']);
src("app/me/page.tsx", "Your profile and your books.", ['import { member } from "@/lib/auth/session"'], ['export default async function Me() { const m = await member(); return <main>{m}</main>; }']);
commit("Sign in with emailed magic links", 4);

// 4. Loans
add("db/schema.ts", "", 'export const loans = pgTable("loans", {', '  id: integer("id").primaryKey(),', '  bookId: integer("book_id").references(() => books.id),', '  borrowerId: integer("borrower_id").references(() => members.id),', '  due: timestamp("due"),', '  returned: timestamp("returned"),', '});');
src("lib/loans/limits.ts", "How many books a member may borrow, and for how long.", [], ['export const MAX_LOANS = 3;', 'export const LOAN_DAYS = 14;']);
src("lib/loans/request.ts", "Borrow a book if it's free and you're under the limit.", ['import { db } from "@/db"', 'import { loans, books } from "@/db/schema"', 'import { eq } from "drizzle-orm"', 'import { MAX_LOANS, LOAN_DAYS } from "@/lib/loans/limits"', 'import { addDays } from "@/lib/dates"'], ['export async function borrow(bookId: number, memberId: number) {', '  const mine = await db.select().from(loans).where(eq(loans.borrowerId, memberId));', '  if (mine.filter((l) => !l.returned).length >= MAX_LOANS) throw new Error("limit");', '  await db.insert(loans).values({ id: Date.now(), bookId, borrowerId: memberId, due: addDays(new Date(), LOAN_DAYS) });', '  await db.update(books).set({ available: false }).where(eq(books.id, bookId));', '}']);
src("lib/loans/return.ts", "Marks a loan returned and frees the book.", ['import { db } from "@/db"', 'import { loans, books } from "@/db/schema"', 'import { eq } from "drizzle-orm"'], ['export async function giveBack(loanId: number, bookId: number) {', '  await db.update(loans).set({ returned: new Date() }).where(eq(loans.id, loanId));', '  await db.update(books).set({ available: true }).where(eq(books.id, bookId));', '}']);
src("app/loans/actions.ts", "Borrow and return buttons.", ['import { borrow } from "@/lib/loans/request"', 'import { giveBack } from "@/lib/loans/return"', 'import { member } from "@/lib/auth/session"'], ['"use server";', 'export async function borrowBook(id: number) { await borrow(id, Number(await member())); }', 'export async function returnBook(loan: number, book: number) { await giveBack(loan, book); }']);
src("app/loans/page.tsx", "Books you've borrowed and lent.", ['import { db } from "@/db"', 'import { loans } from "@/db/schema"', 'import { daysLeft } from "@/lib/dates"', 'import { returnBook } from "./actions"'], ['export default async function Loans() {', '  const all = await db.select().from(loans);', '  return <main>{all.map((l) => <p key={l.id}>{daysLeft(l.due!)} days</p>)}</main>;', '}']);
add("app/books/[id]/page.tsx", 'export { borrowBook } from "@/app/loans/actions";');
commit("Loans: borrow, return, and a three-book limit", 7);

// 5. Nearby shelves
add("db/schema.ts", "", 'export const shelves = pgTable("shelves", {', '  id: integer("id").primaryKey(),', '  ownerId: integer("owner_id").references(() => members.id),', '  postcode: text("postcode"),', '  name: text("name"),', '});');
src("app/near/page.tsx", "Shelves within walking distance.", ['import { db } from "@/db"', 'import { shelves } from "@/db/schema"'], ['export default async function Near() {', '  const all = await db.select().from(shelves);', '  return <main>{all.map((s) => <p key={s.id}>{s.name}</p>)}</main>;', '}']);
add("components/Nav.tsx", 'export const nearLink = <a href="/near">Near me</a>;');
commit("Nearby shelves page", 9);

// 6. Reminders
src("emails/due-tomorrow.tsx", "Email: your borrowed book is due tomorrow.", [], ['export const dueTomorrow = (title: string) => `<p>“${title}” is due back tomorrow.</p>`;']);
src("lib/notify/reminders.ts", "Finds loans due tomorrow and emails the borrower.", ['import { db } from "@/db"', 'import { loans } from "@/db/schema"', 'import { send } from "@/lib/notify/send"', 'import { dueTomorrow } from "@/emails/due-tomorrow"', 'import { daysLeft } from "@/lib/dates"'], ['export async function remindAll() {', '  const open = await db.select().from(loans);', '  for (const l of open.filter((l) => !l.returned && daysLeft(l.due!) === 1)) await send("borrower@…", "Due tomorrow", dueTomorrow("your book"));', '}']);
src("app/api/reminders/route.ts", "Nightly job: send due-tomorrow reminders.", ['import { remindAll } from "@/lib/notify/reminders"'], ['export async function GET() { await remindAll(); return Response.json({ ok: true }); }']);
commit("Nightly email reminders for loans due tomorrow", 11);

// 7. Membership
put("package.json", files["package.json"].replace('"resend": "4.0.0"', '"resend": "4.0.0",\n    "stripe": "17.0.0"'));
add("db/schema.ts", "", 'export const payments = pgTable("payments", {', '  id: text("id").primaryKey(),', '  memberId: integer("member_id").references(() => members.id),', '  amount: integer("amount"),', '  refunded: boolean("refunded").default(false),', '});');
src("lib/money.ts", "Formats pence as pounds.", [], ['export const pounds = (p: number) => `£${(p / 100).toFixed(2)}`;']);
src("lib/billing/stripe.ts", "Stripe checkout for the yearly membership.", ['import Stripe from "stripe"'], ['export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);', 'export const checkout = (email: string) => stripe.checkout.sessions.create({ mode: "subscription", customer_email: email, line_items: [{ price: "price_year", quantity: 1 }], success_url: "https://shelf.example/me" });']);
src("lib/billing/record.ts", "Saves a payment when Stripe confirms it.", ['import { db } from "@/db"', 'import { payments } from "@/db/schema"'], ['export const record = (id: string, memberId: number, amount: number) => db.insert(payments).values({ id, memberId, amount });']);
src("app/api/stripe/route.ts", "Stripe webhook: membership paid or cancelled.", ['import { stripe } from "@/lib/billing/stripe"', 'import { record } from "@/lib/billing/record"'], ['export async function POST(req: Request) {', '  const ev = stripe.webhooks.constructEvent(await req.text(), req.headers.get("stripe-signature")!, process.env.STRIPE_WEBHOOK_SECRET!);', '  if (ev.type === "checkout.session.completed") await record(ev.id, 0, 1200);', '  return Response.json({ ok: true });', '}']);
src("app/join/page.tsx", "Membership: £12 a year.", ['import { checkout } from "@/lib/billing/stripe"', 'import { pounds } from "@/lib/money"', 'import { Button } from "@/components/Button"'], ['export default function Join() { return <main><p>{pounds(1200)} a year</p><Button>Join</Button></main>; }']);
commit("Yearly membership with Stripe checkout and webhook", 14);

// 8. AI blurbs
put("package.json", files["package.json"].replace('"stripe": "17.0.0"', '"stripe": "17.0.0",\n    "@anthropic-ai/sdk": "0.40.0"'));
src("lib/catalog/blurb.ts", "Asks Claude for a two-line, spoiler-free blurb.", ['import Anthropic from "@anthropic-ai/sdk"'], ['const claude = new Anthropic();', 'export async function blurb(title: string) {', '  const r = await claude.messages.create({ model: "claude-haiku-4-5", max_tokens: 120, messages: [{ role: "user", content: `Two spoiler-free lines about ${title}.` }] });', '  return r.content[0].type === "text" ? r.content[0].text : "";', '}']);
put("app/books/[id]/page.tsx", files["app/books/[id]/page.tsx"].replace('import { BookCard } from "@/components/BookCard";', 'import { BookCard } from "@/components/BookCard";\nimport { blurb } from "@/lib/catalog/blurb";').replace("  return <main><BookCard", "  const about = await blurb(b.title);\n  return <main><p>{about}</p><BookCard"));
commit("Book pages: short AI blurbs", 16);

// 9. Admin reports
add("db/schema.ts", "", 'export const reports = pgTable("reports", {', '  id: integer("id").primaryKey(),', '  bookId: integer("book_id").references(() => books.id),', '  reporterId: integer("reporter_id").references(() => members.id),', '  reason: text("reason"),', '  resolved: boolean("resolved").default(false),', '});');
src("lib/auth/roles.ts", "Who counts as staff.", ['import { member } from "@/lib/auth/session"'], ['export async function isStaff() { return (await member())?.endsWith("@shelf.example") ?? false; }']);
src("app/admin/reports/actions.ts", "Resolve a report or hide the book.", ['import { db } from "@/db"', 'import { reports, books } from "@/db/schema"', 'import { eq } from "drizzle-orm"', 'import { isStaff } from "@/lib/auth/roles"'], ['"use server";', 'export async function resolve(id: number) { if (await isStaff()) await db.update(reports).set({ resolved: true }).where(eq(reports.id, id)); }', 'export async function hide(bookId: number) { if (await isStaff()) await db.update(books).set({ available: false }).where(eq(books.id, bookId)); }']);
src("app/admin/reports/page.tsx", "Open reports about books and members.", ['import { db } from "@/db"', 'import { reports } from "@/db/schema"', 'import { resolve, hide } from "./actions"'], ['export default async function Reports() {', '  const open = await db.select().from(reports);', '  return <main>{open.map((r) => <p key={r.id}>{r.reason}</p>)}</main>;', '}']);
commit("Admin: reports queue for staff", 18);

// 10. Admin billing
src("app/admin/billing/actions.ts", "Refund a membership payment.", ['import { stripe } from "@/lib/billing/stripe"', 'import { db } from "@/db"', 'import { payments } from "@/db/schema"', 'import { eq } from "drizzle-orm"', 'import { isStaff } from "@/lib/auth/roles"'], ['"use server";', 'export async function refund(id: string) {', '  if (!(await isStaff())) return;', '  await stripe.refunds.create({ payment_intent: id });', '  await db.update(payments).set({ refunded: true }).where(eq(payments.id, id));', '}']);
src("app/admin/billing/page.tsx", "Payments, with a refund button.", ['import { db } from "@/db"', 'import { payments } from "@/db/schema"', 'import { pounds } from "@/lib/money"', 'import { refund } from "./actions"'], ['export default async function Billing() {', '  const all = await db.select().from(payments);', '  return <main>{all.map((p) => <p key={p.id}>{pounds(p.amount!)}</p>)}</main>;', '}']);
commit("Admin: payments list and refunds", 20);

// 11. Reviews
add("db/schema.ts", "", 'export const reviews = pgTable("reviews", {', '  id: integer("id").primaryKey(),', '  bookId: integer("book_id").references(() => books.id),', '  memberId: integer("member_id").references(() => members.id),', '  stars: integer("stars"),', '  text: text("text"),', '});');
src("lib/catalog/reviews.ts", "Reads and adds book reviews.", ['import { db } from "@/db"', 'import { reviews } from "@/db/schema"', 'import { eq } from "drizzle-orm"'], ['export const forBook = (id: number) => db.select().from(reviews).where(eq(reviews.bookId, id));', 'export const addReview = (bookId: number, memberId: number, stars: number, text: string) => db.insert(reviews).values({ id: Date.now(), bookId, memberId, stars, text });']);
put("app/books/[id]/page.tsx", files["app/books/[id]/page.tsx"].replace('import { blurb } from "@/lib/catalog/blurb";', 'import { blurb } from "@/lib/catalog/blurb";\nimport { forBook } from "@/lib/catalog/reviews";').replace("  const about = await blurb(b.title);", "  const about = await blurb(b.title);\n  const said = await forBook(b.id);").replace("<p>{about}</p>", "<p>{about}</p>{said.map((r) => <q key={r.id}>{r.text}</q>)}"));
src("components/Stars.tsx", "One to five stars.", [], ['export function Stars(p: { n: number }) { return <span>{"★".repeat(p.n)}</span>; }']);
commit("Reviews and star ratings on book pages", 22);

// 12. Limits
put("lib/loans/limits.ts", files["lib/loans/limits.ts"].replace("MAX_LOANS = 3", "MAX_LOANS = 5").replace("LOAN_DAYS = 14", "LOAN_DAYS = 21") + "export const MEMBER_BONUS = 2;\n");
put("lib/loans/request.ts", files["lib/loans/request.ts"].replace('import { addDays } from "@/lib/dates";', 'import { addDays } from "@/lib/dates";\nimport { MEMBER_BONUS } from "@/lib/loans/limits";\nimport { payments } from "@/db/schema";').replace("  if (mine.filter", "  const paid = (await db.select().from(payments).where(eq(payments.memberId, memberId))).length > 0;\n  const max = MAX_LOANS + (paid ? MEMBER_BONUS : 0);\n  if (mine.filter").replace(">= MAX_LOANS", ">= max"));
commit("Members can borrow more books, for longer", 24);

// 13. Fix
put("lib/notify/reminders.ts", files["lib/notify/reminders.ts"].replace("daysLeft(l.due!) === 1", "daysLeft(l.due!, \"Europe/London\") === 1"));
put("lib/dates.ts", files["lib/dates.ts"].replace("export const daysLeft = (due: Date) => Math.ceil((+due - Date.now()) / 864e5);", "export const daysLeft = (due: Date, tz = \"UTC\") => {\n  const now = new Date(new Date().toLocaleString(\"en-US\", { timeZone: tz }));\n  return Math.ceil((+due - +now) / 864e5);\n};"));
commit("Fix: reminders went out a day early in winter", 25);

// The model Atlas reads.
const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(dir, ".atlas"), { recursive: true });
copyFileSync(join(here, "../skills/atlas/examples/shelf.json"), join(dir, ".atlas/model.json"));
console.log(`made ${dir}: ${Object.keys(files).length} files, ${n} commits. Next: node skills/atlas/build.mjs ${join(dir, ".atlas/model.json")}`);
