from datetime import date
from django.db import models
from ai_query.registry import ai_function
from accounts.permissions import is_admin_or_superuser


@ai_function(
    name="fee_status",
    description="Get fee payment status for a student including schedules, payments, and waivers.",
    permissions=["finance:read"],
    parameters={
        "type": "object",
        "properties": {
            "student_id": {
                "type": "string",
                "description": "Student ID to check fee status for",
            },
            "month_from": {
                "type": "string",
                "description": "Start month (YYYY-MM)",
            },
            "month_to": {
                "type": "string",
                "description": "End month (YYYY-MM)",
            },
        },
        "required": ["student_id"],
    },
    result_columns=["Category", "Amount", "Months", "Expected Total", "Status"],
)
def fee_status_handler(user, student_id="", month_from=None, month_to=None):
    from students.models import Student
    from finance.services.fee_status_service import FeeStatusService
    student = Student.objects.filter(deleted_at__isnull=True, student_id__iexact=student_id).first()
    if not student:
        return {
            "type": "summary",
            "explanation": f"No student found with ID '{student_id}'",
            "data": [], "columns": [],
        }
    svc = FeeStatusService(str(student.id), month_from, month_to)
    # get_status() returns a list of fee items directly, not a dict.
    status_list = svc.get_status()
    if status_list is None:
        return {
            "type": "summary",
            "explanation": f"No fee data for {student.name}",
            "data": [], "columns": [],
        }
    data = []
    for item in status_list:
        data.append({
            "Category": item.get('category', ''),
            "Amount": str(item.get('amount', 0)),
            "Months": str(item.get('numMonths', 0)),
            "Expected Total": str(item.get('expectedTotal', 0)),
            "Status": "Paid" if item.get('paid') else "Unpaid",
        })
    return {
        "type": "table",
        "explanation": f"Fee status for {student.name} ({student.student_id})",
        "data": data,
        "columns": ["Category", "Amount", "Months", "Expected Total", "Status"],
    }


@ai_function(
    name="defaulter_report",
    description="Get a report of students with unpaid fee balances, filtered by class or month.",
    permissions=["finance:read"],
    parameters={
        "type": "object",
        "properties": {
            "class_name": {
                "type": "string",
                "description": "Class name to filter (e.g. 'Class 7', 'Seven')",
            },
            "month_from": {
                "type": "string",
                "description": "Start month (YYYY-MM)",
            },
            "month_to": {
                "type": "string",
                "description": "End month (YYYY-MM)",
            },
        },
        "required": [],
    },
    result_columns=["Student", "Class", "Category", "Amount", "Paid", "Balance"],
)
def defaulter_report_handler(user, class_name=None, month_from=None, month_to=None):
    from finance.services.defaulter_service import DefaulterService
    svc = DefaulterService(
        class_name=class_name, month_from=month_from, month_to=month_to,
    )
    svc.resolve_year()
    qs = svc.get_student_queryset()
    students = list(qs.select_related('school_class').only('id', 'name', 'school_class__name')[:100])
    student_ids = [s.id for s in students]
    if not student_ids:
        return {
            "type": "summary",
            "explanation": "No students found",
            "data": [], "columns": [],
        }
    result_list = svc.compute(students, student_ids)
    data = []
    for entry in result_list:
        # DefaulterService._build_result returns 'fees' (not 'fee_details')
        # and 'class' (not 'class_name'). Each fee entry's 'paid' is a bool,
        # not an amount, so we report the student-level balance instead.
        student_balance = entry.get('balance', 0)
        if student_balance <= 0:
            continue
        for fee_entry in entry.get('fees', []):
            if fee_entry.get('paid'):
                continue
            data.append({
                "Student": entry.get('name', ''),
                "Class": entry.get('class', ''),
                "Category": fee_entry.get('name', ''),
                "Amount": str(fee_entry.get('amount', 0)),
                "Paid": "No",
                "Balance": str(student_balance),
            })
    return {
        "type": "table",
        "explanation": f"Defaulter report — {len(data)} unpaid items found",
        "data": data[:200],
        "columns": ["Student", "Class", "Category", "Amount", "Paid", "Balance"],
    }


@ai_function(
    name="ledger_query",
    description="View financial ledger transactions for a bank account with optional date range.",
    permissions=["finance:read"],
    parameters={
        "type": "object",
        "properties": {
            "account_name": {
                "type": "string",
                "description": "Bank account name",
            },
            "date_from": {
                "type": "string",
                "description": "Start date (YYYY-MM-DD)",
            },
            "date_to": {
                "type": "string",
                "description": "End date (YYYY-MM-DD)",
            },
        },
        "required": ["account_name"],
    },
    result_columns=["Date", "Description", "Category", "In", "Out", "Type"],
)
def ledger_query_handler(user, account_name="", date_from=None, date_to=None):
    from finance.services.ledger_service import LedgerService
    svc = LedgerService(account_name, date_from, date_to)
    qs = svc.build_base_queryset().filter(is_cancelled=False)
    transactions = list(qs.values(
        'transaction_date', 'description', 'category',
        'source_account__name', 'destination_account__name',
        'transaction_type', 'amount',
    ).order_by('-transaction_date')[:200])
    data = []
    for t in transactions:
        is_in = t['destination_account__name'] == account_name
        data.append({
            "Date": str(t['transaction_date']),
            "Description": (t['description'] or '')[:60],
            "Category": t['category'] or '',
            "In": str(t['amount']) if is_in else '',
            "Out": str(t['amount']) if not is_in else '',
            "Type": t['transaction_type'] or '',
        })
    return {
        "type": "table",
        "explanation": f"Ledger for {account_name} ({len(data)} entries)",
        "data": data,
        "columns": ["Date", "Description", "Category", "In", "Out", "Type"],
    }


@ai_function(
    name="fee_collected",
    description="Get total fee collection summary for current fiscal year, optionally filtered by class or month.",
    permissions=["finance:read"],
    parameters={
        "type": "object",
        "properties": {
            "class_name": {
                "type": "string",
                "description": "Class name filter (e.g. 'Class 7', 'Seven')",
            },
            "month": {
                "type": "string",
                "description": "Month filter (YYYY-MM)",
            },
        },
        "required": [],
    },
    result_columns=["Month", "Amount", "Count"],
)
def fee_collected_handler(user, class_name=None, month=None):
    from finance.models import Transaction
    from finance.views.base import _fiscal_year_from_date
    from django.db.models import Sum, Count
    from django.db.models.functions import TruncMonth
    fy = _fiscal_year_from_date(date.today())
    qs = Transaction.objects.filter(
        transaction_type='INCOME',
        is_cancelled=False,
        reversal_of_id__isnull=True,
        fiscal_year=fy,
        category__icontains='fee',
    )
    if class_name:
        from core.models import SchoolClass
        cls = SchoolClass.objects.filter(name__iexact=class_name).first()
        if cls:
            qs = qs.filter(student__school_class=cls)
        else:
            return {"type": "summary", "explanation": f"No class found with name '{class_name}'", "data": [], "columns": []}
    if month:
        try:
            year_str, month_str = month.split('-')[:2]
            qs = qs.filter(transaction_date__year=int(year_str), transaction_date__month=int(month_str))
        except (ValueError, AttributeError):
            return {"type": "summary", "explanation": f"Invalid month format '{month}'. Expected YYYY-MM.", "data": [], "columns": []}
    agg = (
        qs.annotate(month_bucket=TruncMonth('transaction_date'))
        .values('month_bucket')
        .annotate(total=Sum('amount'), cnt=Count('id'))
        .order_by('-month_bucket')[:24]
    )
    data = [
        {
            "Month": a['month_bucket'].strftime('%Y-%m') if a['month_bucket'] else '',
            "Amount": str(a['total']),
            "Count": str(a['cnt']),
        }
        for a in agg
    ]
    return {"type": "table", "explanation": f"Fee collection for FY {fy}" + (f" — {class_name}" if class_name else ""), "data": data, "columns": ["Month", "Amount", "Count"]}


@ai_function(
    name="balances",
    description="Get current bank account balances.",
    permissions=["finance:read"],
    parameters={
        "type": "object",
        "properties": {},
        "required": [],
    },
    result_columns=["Account", "Balance"],
)
def balances_handler(user, **kwargs):
    from finance.models import BankAccount, AccountBalance
    from finance.views.base import _fiscal_year_from_date
    from decimal import Decimal
    fy = _fiscal_year_from_date(date.today())
    accounts = BankAccount.objects.filter(is_active=True)
    data = []
    for acct in accounts:
        bal = (
            AccountBalance.objects.filter(account=acct, fiscal_year=fy)
            .order_by('-month')
            .first()
            or AccountBalance.objects.filter(account=acct)
            .order_by('-fiscal_year', '-month')
            .first()
        )
        closing = bal.closing_balance if bal else Decimal('0')
        data.append({
            "Account": acct.display_name or acct.name,
            "Balance": str(closing),
        })
    return {
        "type": "table",
        "explanation": "Current bank account balances",
        "data": data,
        "columns": ["Account", "Balance"],
    }