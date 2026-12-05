import { randomBytes } from "node:crypto";
import * as bcrypt from "bcrypt";
import { and, eq, gt, ne, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { status } from "elysia";
import { db } from "../drizzle";
import {
  accounts,
  type evaluatorLevels,
  evaluators,
  invitations,
  provinces,
  provincialOfficers,
} from "../drizzle/schema";
import { emailQueue } from "../queue/email";
import type { AcceptInvitationDto, CreateInvitationDto } from "../schema/invitation";
import { pgErrorOf } from "./pgError";

export const INVITATION_TTL_SECONDS = 24 * 60 * 60;

type DbHandle = Pick<typeof db, "select" | "insert" | "update">;
type EvaluatorLevel = (typeof evaluatorLevels.enumValues)[number];

type TargetByRole = {
  Evaluator: { role: "Evaluator"; level: EvaluatorLevel; region: number };
  Provincial: { role: "Provincial"; provinceId: number };
};
export type InvitedRole = keyof TargetByRole;
export type InvitationTarget = TargetByRole[InvitedRole];

type InvitationRow<R extends InvitedRole = InvitedRole> = typeof invitations.$inferSelect &
  TargetByRole[R];

type PersonalDetails = { firstName: string; lastName: string; phoneNumber: string };

type RoleRule<R extends InvitedRole> = {
  checkTarget(database: DbHandle, target: TargetByRole[R]): Promise<string | null>;
  createProfile(
    tx: DbHandle,
    accountId: number,
    target: TargetByRole[R],
    details: PersonalDetails,
  ): Promise<void>;
};

const roleRules: { [R in InvitedRole]: RoleRule<R> } = {
  Evaluator: {
    checkTarget: async (database, { region }) => {
      const [province] = await database
        .select({ id: provinces.provinceId })
        .from(provinces)
        .where(eq(provinces.healthRegion, region))
        .limit(1);
      return province ? null : "health region not found";
    },
    createProfile: async (
      tx,
      accountId,
      { level, region },
      { firstName, lastName, phoneNumber },
    ) => {
      await tx.insert(evaluators).values({
        accountId,
        level,
        region,
        firstName,
        lastName,
        phoneNumber,
        isChangePassword: true,
      });
    },
  },
  Provincial: {
    checkTarget: async (database, { provinceId }) => {
      const [province] = await database
        .select({ id: provinces.provinceId })
        .from(provinces)
        .where(eq(provinces.provinceId, provinceId))
        .limit(1);
      return province ? null : "province not found";
    },
    createProfile: async (tx, accountId, { provinceId }, { firstName, lastName, phoneNumber }) => {
      await tx.insert(provincialOfficers).values({
        accountId,
        provinceId,
        firstName,
        lastName,
        phoneNumber,
        isChangePassword: true,
      });
    },
  },
};

const ruleFor = <R extends InvitedRole>(role: R): RoleRule<R> => roleRules[role];

const hashToken = (token: string) => Bun.SHA256.hash(token, "hex");
const generateToken = () => randomBytes(32).toString("hex");
const expiredLinkPlaceholder = () => ({
  tokenHash: hashToken(generateToken()),
  expiresAt: new Date(0),
});
const equalsIgnoringCase = (column: AnyPgColumn, lowercased: string) =>
  eq(sql`lower(${column})`, lowercased);

export const normalizeEmail = (raw: string) => raw.trim().toLowerCase();

export const findEmailConflict = async (
  database: DbHandle,
  email: string,
  excludeInvitationId?: number,
): Promise<string | null> => {
  const [account] = await database
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      or(equalsIgnoringCase(accounts.email, email), equalsIgnoringCase(accounts.username, email)),
    )
    .limit(1);
  if (account) return "email already exists";

  const [invitation] = await database
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.email, email),
        excludeInvitationId === undefined ? undefined : ne(invitations.id, excludeInvitationId),
      ),
    )
    .limit(1);
  return invitation ? "email already invited" : null;
};

export const issueLink = async (
  database: DbHandle,
  invitationId: number,
  correctedEmail?: string,
): Promise<boolean> => {
  const token = generateToken();
  const [invitation] = await database
    .update(invitations)
    .set({
      email: correctedEmail,
      tokenHash: hashToken(token),
      expiresAt: sql`now() + make_interval(secs => ${INVITATION_TTL_SECONDS})`,
    })
    .where(eq(invitations.id, invitationId))
    .returning({ email: invitations.email, role: invitations.role });
  if (!invitation) return false;

  await emailQueue.add(
    "invitation",
    { email: invitation.email, role: invitation.role, token },
    {
      attempts: 3,
      backoff: 5000,
      removeOnComplete: true,
      removeOnFail: { count: 10 },
    },
  );
  return true;
};

const invitationNotFound = () => status(404, { message: "invitation not found" });

const uniqueViolationOn = (error: unknown, constraint: string) => {
  const cause = pgErrorOf(error);
  return cause?.code === "23505" && cause.constraint === constraint;
};

const isInvitedEmailTaken = (error: unknown) => uniqueViolationOn(error, "Invitations_email_key");

type AcceptRefusal = "invalid token" | "username already exists";

class AcceptRefused extends Error {
  constructor(readonly refusal: AcceptRefusal) {
    super(refusal);
  }
}

const acceptRefusalOf = (error: unknown): AcceptRefusal | null => {
  if (error instanceof AcceptRefused) return error.refusal;
  if (uniqueViolationOn(error, "Accounts_username_key")) return "username already exists";
  if (uniqueViolationOn(error, "Accounts_email_key")) return "invalid token";
  return null;
};

export const createInvitationService = (database: typeof db) => ({
  create: async (input: CreateInvitationDto) => {
    const email = normalizeEmail(input.email);

    const conflict = await findEmailConflict(database, email);
    if (conflict) return status(400, { message: conflict });

    const targetProblem = await ruleFor(input.role).checkTarget(database, input);
    if (targetProblem) return status(400, { message: targetProblem });

    const [invitation] = await database
      .insert(invitations)
      .values({ ...input, email, ...expiredLinkPlaceholder() })
      .onConflictDoNothing({ target: invitations.email })
      .returning({ id: invitations.id });
    if (!invitation) return status(400, { message: "email already invited" });

    await issueLink(database, invitation.id);

    return status(201, { id: invitation.id, message: "invitation sent" });
  },

  acceptInvitation: async ({
    token,
    username,
    password,
    firstName,
    lastName,
    phoneNumber,
  }: AcceptInvitationDto) => {
    const tokenHash = hashToken(token);
    const isLive = and(eq(invitations.tokenHash, tokenHash), gt(invitations.expiresAt, sql`now()`));

    // This route is public, so a token that matches nothing must not cost a bcrypt hash. The check
    // does not claim the link. The DELETE below still decides who wins.
    const [live] = await database
      .select({ id: invitations.id })
      .from(invitations)
      .where(isLive)
      .limit(1);
    if (!live) return status(400, { message: "invalid token" });

    const hashedPassword = await bcrypt.hash(password, 12);

    try {
      await database.transaction(async (tx) => {
        // The DELETE is the claim: concurrent accepts serialize on the row lock and the loser
        // gets no row.
        const [claimed] = await tx.delete(invitations).where(isLive).returning();
        if (!claimed) throw new AcceptRefused("invalid token");

        if (await findEmailConflict(tx, claimed.email)) throw new AcceptRefused("invalid token");

        const [usernameTaken] = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(equalsIgnoringCase(accounts.username, username))
          .limit(1);
        if (usernameTaken) throw new AcceptRefused("username already exists");

        // A concurrent accept can still win the same username or email; the unique indexes
        // decide, and acceptRefusalOf maps the violation.
        const [account] = await tx
          .insert(accounts)
          .values({ username, email: claimed.email, password: hashedPassword, role: claimed.role })
          .returning({ id: accounts.id });

        const invitation = claimed as InvitationRow;
        await ruleFor(invitation.role).createProfile(tx, account.id, invitation, {
          firstName,
          lastName,
          phoneNumber,
        });
      });
    } catch (error) {
      const refusal = acceptRefusalOf(error);
      if (refusal) return status(400, { message: refusal });
      throw error;
    }

    return { message: "invitation accepted" };
  },

  resend: async (id: number) => {
    if (!(await issueLink(database, id))) return invitationNotFound();
    return { message: "invitation resent" };
  },

  correctEmail: async (id: number, rawEmail: string) => {
    const [invitation] = await database
      .select({ id: invitations.id })
      .from(invitations)
      .where(eq(invitations.id, id))
      .limit(1);
    if (!invitation) return invitationNotFound();

    const email = normalizeEmail(rawEmail);
    const conflict = await findEmailConflict(database, email, id);
    if (conflict) return status(400, { message: conflict });

    try {
      if (!(await issueLink(database, id, email))) return invitationNotFound();
    } catch (error) {
      if (isInvitedEmailTaken(error)) return status(400, { message: "email already invited" });
      throw error;
    }

    return { message: "invitation email corrected" };
  },

  cancel: async (id: number) => {
    const [cancelled] = await database
      .delete(invitations)
      .where(eq(invitations.id, id))
      .returning({ id: invitations.id });
    if (!cancelled) return invitationNotFound();
    return { message: "invitation cancelled" };
  },
});

export const invitationService = createInvitationService(db);
