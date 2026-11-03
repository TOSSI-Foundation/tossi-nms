import { Button, Form, Input, PasswordToggle } from "@canonical/react-components"
import { BodyModal as Modal } from "@/components/tossi/BodyModal"
import { FormEvent, KeyboardEvent, useState } from "react"
import { PASSWORD_RULE, accountProblem, changePassword, deleteUser, passwordProblem, postUser } from "@/utils/accountQueries"
import { is401UnauthorizedError, is403ForbiddenError, is409ConflictError } from "@/utils/errors"
import { passwordIsValid } from "@/utils/utils"
import { useAuth } from "@/utils/auth"
import { UserEntry } from "@/components/types"
import { useMutation, useQueryClient } from "@tanstack/react-query"

import ErrorNotification from "@/components/ErrorNotification"
import { queryKeys } from "@/utils/queryKeys"

// Enter in a field sends the form: the window's buttons sit outside it, so the browser would not
const enterSends = (send: () => void) => (event: KeyboardEvent<HTMLFormElement>) => {
  if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") {
    event.preventDefault()
    send()
  }
}
const noSubmit = (event: FormEvent) => event.preventDefault()

// closeFn(done): the window closes; `done` says what happened, for the page to show
type accountDeleteActionModalProps = {
  user: UserEntry
  closeFn: (done?: string) => void
}
export function DeleteModal({ user, closeFn }: accountDeleteActionModalProps) {
  const auth = useAuth()
  const [errorText, setErrorText] = useState<string>("")
  const queryClient = useQueryClient()
  const deleteMutation = useMutation({
    mutationFn: deleteUser,
    onSuccess: () => {
      setErrorText("")
      queryClient.invalidateQueries({ queryKey: [queryKeys.users] })
      closeFn(`${user.username} was deleted.`)
    },
    onError: (error) => {
      if (is401UnauthorizedError(error)) { auth.logout(); }
      setErrorText(`Could not delete ${user.username}. ${accountProblem(error)}`)
    },
  })
  return (
    <Modal
      title={`Delete user: ${user.username}`}
      close={() => closeFn()}
      buttonRow={
        <>
          <Button
            onClick={() => closeFn()}>Cancel
          </Button>
          <Button
            appearance="negative"
            disabled={deleteMutation.isPending}
            onClick={() => deleteMutation.mutate({ authToken: auth.user ? auth.user.authToken : "", username: user.username })}
          >
            {deleteMutation.isPending ? "Deleting…" : `Delete ${user.username}`}
          </Button>
        </>
      }>
      <div role="alert">{errorText && <ErrorNotification error={errorText}/>}</div>
      <p>
        <b>{user.username}</b> can no longer sign in to this NMS. What they changed stays as it is.
      </p>
      <p>This cannot be undone: to let them back in, create the account again.</p>
    </Modal >
  )
}

type accountChangePasswordActionModalProps = {
  user: UserEntry
  closeFn: (done?: string) => void
}
export function ChangePasswordModal({ user, closeFn }: accountChangePasswordActionModalProps) {
  const auth = useAuth()
  const queryClient = useQueryClient()
  const [errorText, setErrorText] = useState<string>("")
  const changePWMutation = useMutation({
    mutationFn: changePassword,
    onSuccess: () => {
      setErrorText("")
      queryClient.invalidateQueries({ queryKey: [queryKeys.users] })
      closeFn(auth.user?.username === user.username ? "Your password was changed." : `The password of ${user.username} was changed.`)
    },
    onError: (error) => {
      if (is401UnauthorizedError(error)) { auth.logout(); }
      setErrorText(`Could not change the password. ${accountProblem(error)}`)
    }
  })
  const [password1, setPassword1] = useState<string>("")
  const [password2, setPassword2] = useState<string>("")
  const passwordsMatch = password1 === password2
  const ready = passwordIsValid(password1) && passwordsMatch && !changePWMutation.isPending
  const mine = auth.user?.username === user.username
  const send = () => {
    if (ready) changePWMutation.mutate({ authToken: (auth.user ? auth.user.authToken : ""), username: user.username, password: password1 })
  }
  return (
    <Modal
      title="Change password"
      close={() => closeFn()}
      buttonRow={
        <>
          <Button onClick={() => closeFn()}>Cancel</Button>
          <Button appearance="positive" disabled={!ready} onClick={send}>
            {changePWMutation.isPending ? "Changing…" : "Change password"}
          </Button>
        </>
      }
    >
      <div role="alert">{errorText && <ErrorNotification error={errorText}/>}</div>
      <Form onKeyDown={enterSends(send)} onSubmit={noSubmit}>
        <div className="p-form__group row">
          <Input
            id="InputUsername"
            label="Username"
            type="text"
            name="username"
            autoComplete="username"
            value={user.username}
            disabled={true}
          />
          <PasswordToggle
            help={PASSWORD_RULE}
            id="password1"
            label="New password"
            autoComplete="new-password"
            onChange={(event) => setPassword1(event.target.value)}
            required={true}
            error={passwordProblem(password1)}
          />
          <PasswordToggle
            id="password2"
            label="Confirm the new password"
            autoComplete="new-password"
            onChange={(event) => setPassword2(event.target.value)}
            required={true}
            error={password2 && !passwordsMatch ? "The passwords do not match." : ""}
          />
        </div>
      </Form>
      <p className="t-muted">
        {mine
          ? "You use the new password from your next sign-in."
          : `${user.username} uses the new password from their next sign-in. The NMS sends nobody anything: tell them yourself, by a safe channel.`}
      </p>
    </Modal>
  )
}

type createNewAccountModalProps = {
  closeFn: (done?: string) => void
}
export function CreateUserModal({ closeFn }: createNewAccountModalProps) {
  const auth = useAuth()
  const queryClient = useQueryClient()
  const [username, setUsername] = useState<string>("")
  const [password1, setPassword1] = useState<string>("")
  const [password2, setPassword2] = useState<string>("")
  const [errorText, setErrorText] = useState<string>("")
  const name = username.trim()
  const mutation = useMutation({
    mutationFn: postUser,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.users] })
      setErrorText("")
      closeFn(`${name} can sign in now.`)
    },
    onError: (error: Error) => {
      if (is401UnauthorizedError(error)) { auth.logout(); }
      setErrorText(
        is409ConflictError(error) ? `A user named ${name} already exists.`
          : is403ForbiddenError(error) ? "Only admins can create users."
            : `Could not create the user. ${accountProblem(error)}`
      )
    }
  })
  const passwordsMatch = password1 === password2
  const ready = name.length > 0 && passwordIsValid(password1) && passwordsMatch && !mutation.isPending
  const send = () => {
    if (ready) mutation.mutate({ authToken: (auth.user ? auth.user.authToken : ""), username: name, password: password1 })
  }
  return (
    <Modal
      title="Create user"
      close={() => closeFn()}
      buttonRow={
        <>
          <Button onClick={() => closeFn()}>Cancel</Button>
          <Button appearance="positive" disabled={!ready} onClick={send}>
            {mutation.isPending ? "Creating…" : "Create"}
          </Button>
        </>
      }>
      <div role="alert">{errorText && <ErrorNotification error={errorText}/>}</div>
      <Form onKeyDown={enterSends(send)} onSubmit={noSubmit}>
        <div className="p-form__group row">
          <Input
            id="InputUsername"
            label="Username"
            type="text"
            name="username"
            autoComplete="off"
            help="The name they sign in with. It cannot be changed later."
            required={true}
            onChange={(event) => setUsername(event.target.value)}
          />
          <PasswordToggle
            help={PASSWORD_RULE}
            id="password1"
            label="Password"
            autoComplete="new-password"
            onChange={(event) => setPassword1(event.target.value)}
            required={true}
            error={passwordProblem(password1)}
          />
          <PasswordToggle
            id="password2"
            label="Confirm password"
            autoComplete="new-password"
            onChange={(event) => setPassword2(event.target.value)}
            required={true}
            error={password2 && !passwordsMatch ? "The passwords do not match." : ""}
          />
        </div>
      </Form>
      <p className="t-muted">
        New accounts are users: every page except Users, and subscriber edits. No deploys, servers, RAN or approvals.
      </p>
    </Modal>
  )
}
