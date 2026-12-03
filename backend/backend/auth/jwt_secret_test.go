// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package auth

import (
	"bytes"
	"testing"
)

func TestASignInSurvivesARestartWhenTheKeyIsKeptAtInstall(t *testing.T) {
	t.Setenv("TOSSI_NMS_JWT_SECRET", "0123456789abcdef0123456789abcdef0123456789abcdef")
	a, _ := JWTSecret()
	b, _ := JWTSecret()
	if !bytes.Equal(a, b) {
		t.Fatal("the same kept key must sign every run")
	}
	token, err := GenerateJWT("admin", 1, a)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := getClaimsFromAuthorizationHeader("Bearer "+token, b); err != nil {
		t.Fatalf("a sign-in from before the restart was refused: %v", err)
	}
}

func TestWithNoKeptKeyEachRunHasItsOwn(t *testing.T) {
	t.Setenv("TOSSI_NMS_JWT_SECRET", "")
	a, _ := JWTSecret()
	b, _ := JWTSecret()
	if len(a) != 32 || bytes.Equal(a, b) {
		t.Fatal("without a kept key each run gets a random 32-byte key")
	}
}
