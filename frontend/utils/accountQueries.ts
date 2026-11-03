import { UserEntry } from "@/components/types";
import { WebconsoleApiError } from "@/utils/errors";

export async function listUsers(params: { authToken: string }): Promise<UserEntry[]> {
    try {
        const response = await fetch("/config/v1/account", {
            headers: { "Authorization": "Bearer " + params.authToken }
        })
        const respData = await response.json();
        if (!response.ok) {
            throw new WebconsoleApiError(response.status, respData.error);
        }
        return respData
    } catch (error) {
        console.error(`Error retrieving users: ${error}`);
        throw error;
    }
}

export async function deleteUser(params: { authToken: string, username: string }) {
    try {
        const response = await fetch("/config/v1/account/" + encodeURIComponent(params.username), {
            method: 'DELETE',
            headers: {
                'Authorization': "Bearer " + params.authToken
            }
        })
        const respData = await response.json();
        if (!response.ok) {
            throw new WebconsoleApiError(response.status, respData.error);
        }
        return respData
    } catch (error) {
        console.error(`Error deleting user ${params.username}: ${error}`);
        throw error;
    }
}

export async function changePassword(changePasswordForm: { authToken: string, username: string, password: string }) {
    try {
        const response = await fetch("/config/v1/account/" + encodeURIComponent(changePasswordForm.username) + "/change_password", {
            method: "POST",
            headers: {
                'Authorization': 'Bearer ' + changePasswordForm.authToken
            },
            body: JSON.stringify({ "password": changePasswordForm.password })
        })
        const respData = await response.json();
        if (!response.ok) {
            throw new WebconsoleApiError(response.status, respData.error);
        }
        return respData

    } catch (error) {
        console.error(`Error updating password of user ${changePasswordForm.username}: ${error}`);
        throw error;
    }
}

export async function getStatus() {
    try {
        const response = await fetch("/status")
        if (!response.ok) {
            throw new WebconsoleApiError(response.status, "Failed to get status");
        }
        const respData = await response.json();
        return respData
    } catch (error) {
        console.error(`Error fetching webconsole status: ${error}`);
        throw error;
    }
}

export async function login(userForm: { username: string, password: string }) : Promise<string> {
    try {
        const response = await fetch("/login", {
            method: "POST",
            body: JSON.stringify({ "username": userForm.username, "password": userForm.password })
        })
        const respData = await response.json();
        if (!response.ok) {
            throw new WebconsoleApiError(response.status, respData.error);
        }
        return respData.token

    } catch (error) {
        console.error(`Error logging in as ${userForm.username}: ${error}`);
        throw error;
    }
}

export async function postFirstUser(userForm: { username: string, password: string }) {
    try {
        const response = await fetch("/config/v1/account", {
            method: "POST",
            body: JSON.stringify({ "username": userForm.username, "password": userForm.password })
        })
        const respData = await response.json();
        if (!response.ok) {
            throw new WebconsoleApiError(response.status, respData.error);
        }
        return respData

    } catch (error) {
        console.error(`Error creating first user ${userForm.username}: ${error}`);
        throw error;
    }
}

export async function postUser(userForm: { authToken: string, username: string, password: string }) {
    try {
        const response = await fetch("/config/v1/account", {
            method: "POST",
            body: JSON.stringify({
                "username": userForm.username, "password": userForm.password
            }),
            headers: {
                'Authorization': "Bearer " + userForm.authToken
            }
        })
        const respData = await response.json();
        if (!response.ok) {
            throw new WebconsoleApiError(response.status, respData.error);
        }
        return respData
    } catch (error) {
        console.error(`Error creating user ${userForm.username}: ${error}`);
        throw error;
    }
}

/** an account call's failure in words, with the NMS's own reason when it gave one */
export function accountProblem(error: unknown): string {
    if (error instanceof WebconsoleApiError) {
        const why = error.message.replace(/^\d+:\s*/, "").replace(/\.$/, "");
        return why && why !== "undefined"
            ? `${why.charAt(0).toUpperCase()}${why.slice(1)} (HTTP ${error.status}).`
            : `The NMS answered HTTP ${error.status} ${error.statusText}.`;
    }
    if (error instanceof TypeError) return "The NMS is not answering.";
    if (error instanceof SyntaxError) return "The NMS answered with something that is not JSON.";
    return error instanceof Error ? error.message : String(error);
}

/** why the sign-in and set-up pages cannot go on: the NMS's status check (GET /status) failed */
export function statusProblem(error: unknown): string {
    if (error instanceof WebconsoleApiError && error.status === 404) return "This NMS has no sign-in (GET /status was not found). Turn on its authentication to use the NMS.";
    if (error instanceof WebconsoleApiError) return `The NMS answered HTTP ${error.status} to its status check. Reload the page to try again.`;
    return "The NMS is not answering. Reload the page to try again.";
}

// the password rule (utils.passwordIsValid), as the forms state it
export const PASSWORD_RULE = "At least 8 characters, with a capital letter, a lowercase letter, and a number or a symbol.";

/** what a new password still needs, by the same rule as passwordIsValid; "" when it is good or still empty */
export function passwordProblem(pw: string): string {
    if (!pw) return "";
    if (pw.length < 8) return "Use 8 or more characters.";
    if (!/[A-Z]/.test(pw)) return "Add a capital letter.";
    if (!/[a-z]/.test(pw)) return "Add a lowercase letter.";
    if (!/[^A-Za-z]/.test(pw)) return "Add a number or a symbol.";
    return "";
}
