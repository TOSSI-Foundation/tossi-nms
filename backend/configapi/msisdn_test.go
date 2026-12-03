// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package configapi

import "testing"

func TestMsisdnForImsi(t *testing.T) {
	cases := []struct {
		imsi, mcc, mnc, want string
	}{
		{"001010100007488", "001", "01", "0100007488"}, // lab SIM, 2-digit MNC
		{"001010100007489", "001", "01", "0100007489"}, // its neighbour gets its own number
		{"310410123456789", "310", "410", "123456789"}, // 3-digit MNC
	}
	for _, c := range cases {
		if got := msisdnForImsi(c.imsi, c.mcc, c.mnc); got != c.want {
			t.Errorf("msisdnForImsi(%q, %q, %q) = %q, want %q", c.imsi, c.mcc, c.mnc, got, c.want)
		}
	}
}
