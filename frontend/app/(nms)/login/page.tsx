"use client"

import { FormEvent, useEffect, useState } from "react"
import { Input, PasswordToggle, Button, Form, Notification } from "@canonical/react-components";
import { is401UnauthorizedError } from "@/utils/errors"
import { accountProblem, getStatus, login, statusProblem } from "@/utils/accountQueries"
import { queryKeys } from "@/utils/queryKeys";
import { statusResponse } from "@/components/types"
import { sessionCookie, takeSessionEnded, useAuth } from "@/utils/auth"
import { useCookies } from "react-cookie"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useRouter } from "next/navigation"

import AuthLayout, { CapsLockNote, useCapsLock } from "@/components/tossi/AuthLayout";
import ErrorNotification from "@/components/ErrorNotification";
import Loader from "@/components/Loader";


function LoginForm() {
    const router = useRouter()
    const [, setCookie] = useCookies(['user_token']);
    const [username, setUsername] = useState<string>("")
    const [password, setPassword] = useState<string>("")
    const [errorText, setErrorText] = useState<string>("")
    // a session that ended by itself (it expired, or the NMS no longer accepts it) is told once
    const [ended, setEnded] = useState(false)
    useEffect(() => {
        setEnded(takeSessionEnded())
    }, [])

    const mutation = useMutation({
        mutationFn: login,
        onSuccess: (result) => {
            setErrorText("")
            setCookie('user_token', result, sessionCookie())
            router.replace('/overview')
        },
        onError: (error: Error) => {
            setErrorText(is401UnauthorizedError(error) ? "Wrong username or password." : `Could not sign in. ${accountProblem(error)}`)
        }
    })
    const ready = username.trim().length > 0 && password.length > 0 && !mutation.isPending
    const [caps, capsKeys] = useCapsLock()
    // the button and Enter in either field both send the form
    const submit = (event: FormEvent) => {
        event.preventDefault()
        if (ready) mutation.mutate({ username: username.trim(), password: password })
    }
    return (
        <Form onSubmit={submit} {...capsKeys}>
            {ended && !errorText && (
                <Notification severity="information" title="Signed out">
                    Your session ended. Sign in again to go on.
                </Notification>
            )}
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
                id="InputPassword"
                label="Password"
                name="password"
                autoComplete="current-password"
                required={true}
                onChange={(event) => setPassword(event.target.value)}
            />
            <CapsLockNote on={caps} />
            <div role="alert">{errorText && <ErrorNotification error={errorText}/>}</div>
            <Button type="submit" appearance="positive" disabled={!ready}>
                {mutation.isPending ? "Signing in…" : "Sign in"}
            </Button>
        </Form>
    )
}

export default function LoginPage() {
    const router = useRouter()
    const { user } = useAuth()
    const statusQuery = useQuery<statusResponse, Error>({
        queryKey: [queryKeys.status],
        queryFn: getStatus,
        retry: false,
    })
    const uninitialized = statusQuery.isSuccess && !statusQuery.data?.initialized
    // an NMS with no account yet is set up first; someone already signed in goes on to the Overview
    useEffect(() => {
        if (uninitialized) router.replace("/initialize")
        else if (user) router.replace("/overview")
    }, [uninitialized, user, router])

    return (
        <AuthLayout title="Sign in">
            {statusQuery.isPending || uninitialized ? (
                <Loader text="Checking the NMS…" />
            ) : statusQuery.isError ? (
                <div role="alert"><ErrorNotification error={statusProblem(statusQuery.error)} /></div>
            ) : (
                <LoginForm />
            )}
        </AuthLayout>
    )
}
