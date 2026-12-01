from rest_framework import serializers

from .builders import headline
from .models import AnnualReport


class AnnualReportListSerializer(serializers.ModelSerializer):
    title = serializers.CharField(read_only=True)
    report_type_display = serializers.CharField(
        source="get_report_type_display", read_only=True
    )
    organization_name = serializers.CharField(
        source="organization.name", read_only=True
    )
    headline = serializers.SerializerMethodField()
    is_new = serializers.SerializerMethodField()

    class Meta:
        model = AnnualReport
        fields = [
            "id",
            "organization",
            "organization_name",
            "year",
            "report_type",
            "report_type_display",
            "title",
            "currency_code",
            "currency_symbol",
            "generated_at",
            "headline",
            "is_new",
        ]

    def get_headline(self, obj):
        return headline(obj.report_type, obj.data)

    def get_is_new(self, obj):
        viewed = self.context.get("viewed_ids")
        if viewed is None:
            return False
        return obj.pk not in viewed


class AnnualReportDetailSerializer(AnnualReportListSerializer):
    class Meta(AnnualReportListSerializer.Meta):
        fields = AnnualReportListSerializer.Meta.fields + ["data"]
