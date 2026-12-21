from django.contrib import admin

from .models import Creditor, MoneyReceived, Repayment, RepaymentAllocation


class AllocationInline(admin.TabularInline):
    model = RepaymentAllocation
    extra = 0


@admin.register(Repayment)
class RepaymentAdmin(admin.ModelAdmin):
    list_display = ("repayment_id", "organization", "creditor", "amount", "date")
    inlines = [AllocationInline]


admin.site.register(Creditor)
admin.site.register(MoneyReceived)
