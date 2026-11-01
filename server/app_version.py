"""应用版本单一来源。

sidecar 运行时（/api/health、FastAPI 元数据）从这里读；
package.json / pyproject.toml / Kerf_InnoSetup.iss 的落点由 scripts/version.mjs 同步，
CI 用 scripts/check_version.mjs 守住一致性。
"""

from __future__ import annotations

APP_VERSION = "0.1.0"
