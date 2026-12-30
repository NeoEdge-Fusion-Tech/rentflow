from django.apps import AppConfig


class UsersConfig(AppConfig):
    name = "users"

    def ready(self):
        from django.core import checks

        from .deletion_log import connect

        connect()

        @checks.register(checks.Tags.security, deploy=True)
        def secret_key_is_set(app_configs, **kwargs):
            from django.conf import settings

            if not settings.DEBUG and getattr(settings, "USING_DEV_SECRET_KEY", False):
                return [
                    checks.Warning(
                        "SECRET_KEY isn't set, so the development key (which "
                        "is in the code) signs sign-in tokens.",
                        hint="Set SECRET_KEY in the server's environment.",
                        id="users.W001",
                    )
                ]
            return []
