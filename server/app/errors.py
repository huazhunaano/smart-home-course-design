# -*- coding: utf-8 -*-
"""领域错误：服务层抛出，入口层统一转换为 HTTP 响应。"""


class DomainError(Exception):
    def __init__(self, code: str, message: str, status: int = 400,
                 details: list | None = None):
        self.code = code
        self.message = message
        self.status = status
        self.details = details
        super().__init__(message)
