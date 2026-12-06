"use client"

import { Input, PasswordToggle, Button, Form } from "@/components/tossi/vanilla";
import { PASSWORD_RULE, accountProblem, getStatus, login, passwordProblem, postFirstUser, statusProblem } from "@/utils/accountQueries"
import { passwordIsValid } from "@/utils/utils"
import { queryKeys } from "@/utils/queryKeys";
import { statusResponse } from "@/components/types"
import { sessionCookie } from "@/utils/auth"
import { useCookies } from "react-cookie"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { FormEvent, useEffect, useState } from "react"

import AuthLayout, { CapsLockNote, useCapsLock } from "@/components/tossi/AuthLayout";
import ErrorNotification from "@/components/ErrorNotification";
import Loader from "@/components/Loader";


function InitializeForm({ onCreated }: { onCreated: () => void }) {
    const router = useRouter();
    const [, setCookie] = useCookies(['user_token']);
    const [errorText, setErrorText] = useState<string>("");
    const queryClient = useQueryClient();
    const [username, setUsername] = useState<string>("")
    const [password1, setPassword1] = useState<string>("")
    const [password2, setPassword2] = useState<string>("")
    const name = username.trim()

    const loginMutation = useMutation({
        mutationFn: login,
        onSuccess: (result) => {
            setErrorText("");
            setCookie('user_token', result, sessionCookie())
            router.replace('/overview');
        },
        onError: (error: Error) => {
            // the account is there; only signing in with it failed
            setErrorText(`The admin account was created, but signing in failed. ${accountProblem(error)} Sign in on the login page.`);
        }
    })
    const postUserMutation = useMutation({
        mutationFn: postFirstUser,
        onSuccess: () => {
            setErrorText("")
            onCreated()                     // made here: this page signs in and goes on, never to the login page
            loginMutation.mutate({ username: name, password: password1 });
            setTimeout(async () => { // Wait 100 ms before invalidating due to a race condition
                await queryClient.invalidateQueries({ queryKey: [queryKeys.status] });
              }, 100);
        },
        onError: (error: Error) => {
            setErrorText(`Could not create the admin account. ${accountProblem(error)}`)
        }
    })
    const passwordsMatch = password1 === password2
    const busy = postUserMutation.isPending || loginMutation.isPending
    const ready = name.length > 0 && passwordIsValid(password1) && passwordsMatch && !busy
    const [caps, capsKeys] = useCapsLock()
    // the button and Enter in any field both send the form
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (ready) postUserMutation.mutate({ username: name, password: password1 });
    }

    return (
        <Form onSubmit={submit} {...capsKeys}>
            <div role="alert">{errorText && <ErrorNotification error={errorText}/>}</div>
            <Input
                id="InputUsername"
                label="Username"
                type="text"
                name="username"
                autoComplete="username"
                autoFocus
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
            <CapsLockNote on={caps} />
            <p className="t-muted" style={{ fontSize: 14.5 }}>
                The admin account: deploys, servers, approvals and other accounts. Keep its password safe.
            </p>
            <Button type="submit" appearance="positive" disabled={!ready}>
                {postUserMutation.isPending ? "Creating the account…" : loginMutation.isPending ? "Signing in…" : "Create and sign in"}
            </Button>
        </Form>
    )
}

export default function Initialize() {
    const router = useRouter()
    // the admin this page has just made: the NMS now says "initialized", but the sign-in that follows takes the user on
    // (live 2026-12-05: the page went to the login page meanwhile and stayed on "Checking the NMS…" until a reload)
    const [created, setCreated] = useState(false)
    const statusQuery = useQuery<statusResponse, Error>({
        queryKey: [queryKeys.status],
        queryFn: getStatus,
        retry: false
    })
    const initialized = statusQuery.isSuccess && !!statusQuery.data?.initialized
    // an NMS that has its admin already is signed in to instead
    useEffect(() => {
        if (initialized && !created) router.replace("/login")
    }, [initialized, created, router])

    return (
        <AuthLayout title="Set up TOSSI NMS" sub="Create the first admin account.">
            {statusQuery.isPending || (initialized && !created) ? (
                <Loader text="Checking the NMS…" />
            ) : statusQuery.isError ? (
                <div role="alert"><ErrorNotification error={statusProblem(statusQuery.error)} /></div>
            ) : (
                <InitializeForm onCreated={() => setCreated(true)} />
            )}
        </AuthLayout>
    )
}
