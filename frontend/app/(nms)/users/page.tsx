"use client"

import { Button, Icon, List, MainTable } from "@canonical/react-components"
import { ChangePasswordModal, CreateUserModal, DeleteModal } from "@/app/(nms)/users/modals"
import { ConCells, ConShare, Console, type ConPartTone } from "@/components/tossi/console/Console"
import { Toast } from "@/components/tossi/ui"
import { is401UnauthorizedError, is403ForbiddenError } from "@/utils/errors"
import { accountProblem, listUsers } from "@/utils/accountQueries"
import { MainTableRow } from "@canonical/react-components/dist/components/MainTable/MainTable"
import { useAuth } from "@/utils/auth"
import { useQuery } from "@tanstack/react-query"
import { UserEntry } from "@/components/types"
import { useEffect, useRef, useState } from "react"

import ErrorNotification from "@/components/ErrorNotification"
import Loader from "@/components/Loader"
import PageContent from "@/components/PageContent"
import PageHeader from "@/components/PageHeader"
import { queryKeys } from "@/utils/queryKeys"

import "@/app/(nms)/templates/styles.scss";

const CREATE_USER = "create user" as const;
const CHANGE_PASSWORD = "change password" as const;
const DELETE = "delete" as const;

const roleTone = (role: number): ConPartTone => (role == 1 ? "teal" : "info")

type modalData = {
  user: UserEntry
  type: typeof CREATE_USER | typeof CHANGE_PASSWORD | typeof DELETE;
}

export default function Users() {
  const [modalData, setModalData] = useState<modalData | null>(null);
  const [toast, setToast] = useState<string | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const auth = useAuth()
  const query = useQuery<UserEntry[], Error>({
    queryKey: [queryKeys.users, auth.user?.authToken],
    queryFn: () => listUsers({ authToken: auth.user ? auth.user.authToken : "" }),
    enabled: auth.user ? true : false,
  })
  // a sign-in the NMS refuses ends the session (in an effect: never while rendering)
  const refused = query.status == "error" && is401UnauthorizedError(query.error)
  const logout = useRef(auth.logout)
  logout.current = auth.logout
  useEffect(() => {
    if (refused) logout.current()
  }, [refused])

  // a window opens from a button; when it closes, focus goes back to that button (the Vanilla modal does not do it)
  const open = (m: modalData) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setModalData(m)
  }
  const close = (done?: string) => {
    setModalData(null)
    if (done) setToast(done)
    setTimeout(() => {
      if (opener.current?.isConnected) opener.current.focus()
    }, 0)
  }

  if (query.status == "pending") { return <Loader text="Reading the accounts…"/> }
  if (query.status == "error") {
    const forbidden = is403ForbiddenError(query.error)
    return (
      <>
        <PageHeader title="Users">
          {!forbidden && <Button onClick={() => { query.refetch() }}>Try again</Button>}
        </PageHeader>
        <ErrorNotification error={forbidden ? "Only admins can see and manage the NMS accounts." : `Could not read the accounts. ${accountProblem(query.error)}`} />
      </>
    )
  }
  const users = Array.from(query.data ? query.data : [])
  // role 1 is an admin: the accounts that can deploy, add servers and manage these accounts
  const admins = users.filter((u) => u.role == 1).length
  const others = users.length - admins
  const me = auth.user?.username
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
  const tableContent: MainTableRow[] = users.map((user) => {
    const admin = user.role == 1
    const mine = user.username === me
    // an admin changes their own password; an admin account is never deleted here, nor your own
    const canChange = !admin || mine
    return {
      key: user.username,
      columns: [
        { content: mine ? <>{user.username} <span className="t-faint">· you</span></> : user.username },
        { content: admin ? "Admin" : "User" },
        {
          content:
            <List
              inline
              className="actions-list"
              items={[
                <Button
                  key="edit"
                  dense
                  appearance="base"
                  title={canChange ? `Change the password of ${user.username}` : "An admin changes their own password"}
                  aria-label={`Change the password of ${user.username}`}
                  disabled={!canChange}
                  onClick={() => open({ user: user, type: CHANGE_PASSWORD })}
                >
                  Change password
                </Button>,
                <Button
                  key="delete"
                  dense
                  appearance="base"
                  title={admin ? "An admin account cannot be deleted" : mine ? "You cannot delete your own account" : `Delete ${user.username}`}
                  aria-label={`Delete ${user.username}`}
                  disabled={admin || mine}
                  onClick={() => open({ user: user, type: DELETE })}
                >
                  Delete
                </Button>
              ]}
            />,
          className: "u-align--right",
        }
      ],
      sortData: { username: user.username.toLowerCase(), role: admin ? 0 : 1 },
    };
  });

  return (
    <>
      <PageHeader title={`Users (${users.length})`}>
        <Button
          hasIcon
          appearance="base"
          onClick={() => { query.refetch() }}
          title="Read the accounts again"
          aria-label="Read the accounts again"
        >
          <Icon name="restart" />
        </Button>
        <Button appearance="positive" onClick={() => open({ user: {} as UserEntry, type: CREATE_USER })}>
          Create user
        </Button>
      </PageHeader>
      <Console
        label="Accounts at a glance"
        title={`${plural(users.length, "account")}: ${plural(admins, "admin")}, ${plural(others, "user")}`}
        sub="Admins run everything; users edit subscribers."
        side={auth.user ? `Signed in as ${auth.user.username}` : undefined}
        counters={[
          { key: "all", label: "accounts", value: users.length },
          { key: "admins", label: "admins", value: admins },
          { key: "users", label: "users", value: others },
        ]}
      >
        <ConShare
          title="By role"
          unit="accounts"
          parts={[
            { key: "admin", label: "admins", value: admins, tone: "teal" },
            { key: "user", label: "users", value: others, tone: "info" },
          ]}
        />
        <ConCells
          title="Accounts"
          cells={users.map((u) => ({
            key: u.username,
            label: u.username === me ? `${u.username} · you` : u.username,
            value: 1,
            tone: roleTone(u.role),
            title: `${u.username}: ${u.role == 1 ? "admin" : "user"}`,
          }))}
        />
      </Console>
      <PageContent>
        <MainTable
          sortable
          defaultSort="username"
          defaultSortDirection="ascending"
          headers={[
            { content: "Username", sortKey: "username" },
            { content: "Role", sortKey: "role" },
            { content: "Actions", className: "u-align--right" },
          ]}
          rows={tableContent}
          emptyStateMsg="No accounts yet."
        />
        <section className="t-box t-roles" aria-labelledby="t-roles-head">
          <h2 id="t-roles-head" className="t-section-title">What each role can do</h2>
          <dl className="t-kv">
            <dt>Admin</dt>
            <dd>Everything a user can, plus: deploy, servers, agent approvals, AI model, SIM keys, RAN controls and user accounts.</dd>
            <dt>User</dt>
            <dd>Every page except Users; edits subscribers and their own password.</dd>
          </dl>
          <p className="t-muted" style={{ fontSize: 14.5, margin: "10px 0 0" }}>
            SIM keys are hidden in these pages only: the core API still gives them to any signed-in account (fix pending). Give the RAN
            backend&apos;s token to admins only.
          </p>
        </section>
      </PageContent>
      {modalData?.type == DELETE && <DeleteModal user={modalData.user} closeFn={close} />}
      {modalData?.type == CHANGE_PASSWORD && <ChangePasswordModal user={modalData.user} closeFn={close} />}
      {modalData?.type == CREATE_USER && <CreateUserModal closeFn={close} />}
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  )
}
