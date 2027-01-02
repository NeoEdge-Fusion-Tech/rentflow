from django.test import TestCase
from rest_framework.test import APIClient

from .models import Organization, User
from .signup_source import clean


class SignupSourceTests(TestCase):
    def register(self, email, **extra):
        return APIClient().post(
            "/api/users/register/",
            {
                "company_name": f"Co {email}",
                "full_name": "Ada Obi",
                "email": email,
                "password": "Str0ng!Passw0rd",
                **extra,
            },
            format="json",
        )

    def test_link_tags_are_folded_into_one_name(self):
        self.assertEqual(clean("IG"), "instagram")
        self.assertEqual(clean("insta"), "instagram")
        self.assertEqual(clean("twitter"), "x")
        self.assertEqual(clean("wa"), "whatsapp")
        self.assertEqual(clean("Partner Fair!"), "partnerfair")
        self.assertEqual(clean("", "https://l.instagram.com/?u=x"), "instagram")
        self.assertEqual(clean("", "https://t.co/abc"), "x")
        self.assertEqual(clean("", "https://www.someblog.ng/post"), "someblog.ng")
        self.assertEqual(clean("", "https://app.test/login", "app.test"), "direct")
        self.assertEqual(clean(""), "direct")

    def test_sign_up_keeps_where_they_came_from(self):
        res = self.register(
            "a@example.com",
            signup_source="ig",
            signup_campaign="jan-launch",
            signup_referrer="https://l.instagram.com/",
        )
        self.assertEqual(res.status_code, 201, res.data)
        org = User.objects.get(email="a@example.com").organization
        self.assertEqual(org.signup_source, "instagram")
        self.assertEqual(org.signup_campaign, "jan-launch")
        self.assertEqual(org.signup_referrer, "l.instagram.com")

        self.register("b@example.com")
        org = User.objects.get(email="b@example.com").organization
        self.assertEqual(org.signup_source, "direct")

    def test_super_admin_list_is_newest_first_with_source(self):
        self.register("a@example.com", signup_source="wa")
        self.register("b@example.com", signup_source="x")
        admin = User.objects.create(
            username="root", email="root@example.com", is_staff=True
        )
        api = APIClient()
        api.force_authenticate(admin)
        data = api.get("/api/users/superadmin/organizations/").json()
        rows = data["results"] if isinstance(data, dict) else data
        self.assertEqual([r["signup_source"] for r in rows[:2]], ["x", "whatsapp"])
        self.assertTrue(Organization.objects.filter(signup_source="x").exists())
