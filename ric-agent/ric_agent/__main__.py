# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
import sys

from .api import main, main_ops

# `python -m ric_agent ops`: the RIC ops agent (its repairs only, started and stopped with the RICs by the deploy agent)
main_ops() if sys.argv[1:2] == ["ops"] else main()
