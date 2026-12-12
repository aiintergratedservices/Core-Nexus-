"""Typed, sanitized gateway errors."""
class GatewayError(Exception):
    """An HTTP or protocol error returned by a personal-agent gateway."""
    def __init__(self, status: int, code: str, message: str):
        self.status = status
        self.code = code
        self.message = message
        super().__init__(f"{code} ({status}): {message}")
