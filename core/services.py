import logging
import re
from datetime import datetime, timezone
from django.db import transaction as db_transaction
from students.models import Student
from core.models import SchoolClass

logger = logging.getLogger(__name__)


def _extract_bare_roll(roll, source_class_order=None):
    """Strip a leading 'r' and any previous {YYYY}{CC}{roll} prefix.

    When the source class order is known, match its class code with or
    without zero-padding: legacy rolls such as '2026111' (2026|1|11) lost
    the padding, so assuming a fixed 6-char prefix would eat a roll digit.
    """
    bare = (roll or '').lstrip('r')
    if bare.isdigit() and len(bare) >= 4:
        prefix_year = int(bare[:4])
        if 1900 <= prefix_year <= 2100:
            if source_class_order is not None:
                class_code = source_class_order + 1
                for code_str in (f'{class_code:02d}', str(class_code)):
                    prefix = f'{prefix_year}{code_str}'
                    if bare.startswith(prefix) and len(bare) > len(prefix):
                        return bare[len(prefix):]
            if len(bare) >= 7:
                return bare[6:]
    return bare


def _new_roll_for_promotion(year, new_class_order, roll, source_class_order=None):
    """Generate {year}{classCode:02d}{rollNum} format, e.g. 20270201"""
    bare_roll = _extract_bare_roll(roll, source_class_order)
    if bare_roll.isdigit() and len(bare_roll) < 2:
        bare_roll = bare_roll.zfill(2)
    class_code = new_class_order + 1
    return f'{year}{class_code:02d}{bare_roll}'


def _unique_class_name(base_name, existing_names):
    """Return base_name if unused, otherwise append a numeric suffix."""
    if base_name not in existing_names:
        existing_names.add(base_name)
        return base_name
    suffix = 2
    while f'{base_name} ({suffix})' in existing_names:
        suffix += 1
    candidate = f'{base_name} ({suffix})'
    existing_names.add(candidate)
    return candidate


def promote_all(data, is_dry_run=False):
    """Execute end-of-year student promotion.

    Returns dict with keys: promoted, graduated, classesCreated, error.
    """
    now = datetime.now(timezone.utc)

    if 'from_class_id' in data and 'to_class_id' in data:
        return _simple_promote(data, is_dry_run)

    target_year_name = (data.get('targetYearName') or '').strip()
    session_value = target_year_name.lstrip('FY').strip() if target_year_name else ''
    year_match = re.search(r'\d{4}', session_value)
    target_year = int(year_match.group(0)) if year_match else None

    classes = list(SchoolClass.objects.order_by('order', 'name'))
    if not classes:
        return {'error': 'No classes found. Create classes before promoting.'}

    seen_orders = set()
    for cls in classes:
        if cls.order in seen_orders:
            return {
                'error': f'Duplicate class order ({cls.order}) found. Reorder classes before promoting.'
            }
        seen_orders.add(cls.order)

    max_class_order = max(c.order for c in classes) if classes else 0
    existing_names = {c.name for c in classes}

    promoted = []
    classes_created = []
    class_by_order = {cls.order: cls for cls in classes}
    planned_class_names = {}

    moves = []
    grads = []
    new_rolls = {}
    affected_ids = []
    target_rolls_by_order = {}

    for cls in classes:
        qs = Student.objects.filter(
            school_class=cls, deleted_at__isnull=True,
            graduated_at__isnull=True,
        )
        if session_value:
            qs = qs.exclude(session=session_value)
        students = list(qs)
        if not students:
            continue

        next_order = cls.order + 1

        if next_order > max_class_order:
            grads.append((cls, students))
            affected_ids.extend(s.id for s in students)
            continue

        next_class = class_by_order.get(next_order)
        if not next_class:
            next_class_name = planned_class_names.get(next_order)
            if not next_class_name:
                next_class_name = _unique_class_name(f'Class {next_order + 1}', existing_names)
                planned_class_names[next_order] = next_class_name
                classes_created.append(next_class_name)
        else:
            next_class_name = next_class.name

        promoted.append({
            'from': cls.name,
            'to': next_class_name,
            'count': len(students),
            **({'newClass': True} if not next_class else {}),
        })
        moves.append((cls, next_order, next_class, next_class_name, students))
        affected_ids.extend(s.id for s in students)

        # Track rolls assigned to this destination class (including staying students).
        used_rolls = target_rolls_by_order.setdefault(next_order, set())
        if next_class and not used_rolls and session_value:
            staying_rolls = Student.objects.filter(
                school_class=next_class,
                deleted_at__isnull=True,
                graduated_at__isnull=True,
                session=session_value,
            ).exclude(roll='').values_list('roll', flat=True)
            used_rolls.update(staying_rolls)

        for s in students:
            old_roll = _extract_bare_roll(s.roll, cls.order)
            if target_year and old_roll.isdigit():
                candidate_roll = _new_roll_for_promotion(str(target_year), next_order, old_roll, cls.order)
                if candidate_roll in used_rolls:
                    return {
                        'error': (
                            f'Roll conflict in {cls.name} → {next_class_name}: '
                            f'student "{s.name}" (roll {s.roll}) would get duplicate roll '
                            f'"{candidate_roll}". Fix duplicate rolls before promoting.'
                        )
                    }
                used_rolls.add(candidate_roll)
                new_rolls[s.id] = candidate_roll
            elif s.roll:
                if s.roll in used_rolls:
                    return {
                        'error': (
                            f'Roll conflict in {cls.name} → {next_class_name}: '
                            f'student "{s.name}" keeps roll "{s.roll}", which already exists '
                            f'in {next_class_name}.'
                        )
                    }
                used_rolls.add(s.roll)

    for cls, students in grads:
        for s in students:
            old_roll = _extract_bare_roll(s.roll, cls.order)
            if target_year and old_roll.isdigit():
                new_order = cls.order + 1
                new_rolls[s.id] = _new_roll_for_promotion(str(target_year), new_order, old_roll, cls.order)

    if not is_dry_run and (moves or grads):
        with db_transaction.atomic():
            # Create any missing target classes inside the transaction.
            resolved_moves = []
            for cls, next_order, next_class, next_class_name, students in moves:
                if not next_class:
                    next_class = class_by_order.get(next_order)
                if not next_class:
                    next_class = SchoolClass.objects.create(
                        name=next_class_name, order=next_order,
                    )
                    class_by_order[next_order] = next_class
                resolved_moves.append((cls, next_class, students))

            # Temporarily assign unique placeholder rolls to avoid transient
            # (roll, school_class) collisions during bulk reassignment.
            if new_rolls:
                students_to_update = list(Student.objects.filter(id__in=new_rolls.keys()))
                for s in students_to_update:
                    s.roll = f'__tmp__{s.id}'
                Student.objects.bulk_update(students_to_update, ['roll'])

            for cls, next_class, students in resolved_moves:
                for s in students:
                    s.school_class = next_class
                Student.objects.bulk_update(students, ['school_class'])

            for cls, students in grads:
                for s in students:
                    s.graduated_at = now
                    s.school_class = None
                Student.objects.bulk_update(students, ['graduated_at', 'school_class'])

            if new_rolls:
                for s in students_to_update:
                    s.roll = new_rolls[s.id]
                Student.objects.bulk_update(students_to_update, ['roll'])

            if session_value and affected_ids:
                Student.objects.filter(id__in=affected_ids).update(
                    session=session_value,
                )

    return {
        'promoted': promoted,
        'graduated': [{'from': cls.name, 'count': len(students)} for cls, students in grads],
        'classesCreated': classes_created,
    }


def _simple_promote(data, is_dry_run):
    """Simple class-to-class promotion."""
    from_id = data['from_class_id']
    to_id = data['to_class_id']
    qs = Student.objects.filter(
        school_class_id=from_id, deleted_at__isnull=True, graduated_at__isnull=True,
    )
    count = qs.count()
    if not is_dry_run:
        with db_transaction.atomic():
            qs.update(school_class_id=to_id)
    from_name = SchoolClass.objects.filter(id=from_id).values_list('name', flat=True).first() or str(from_id)
    to_name = SchoolClass.objects.filter(id=to_id).values_list('name', flat=True).first() or str(to_id)
    return {
        'promoted': [{'from': from_name, 'to': to_name, 'count': count}],
        'graduated': [],
        'classesCreated': [],
    }


def auto_create_fee_schedules_for_service(service_type):
    """Create FeeSchedule entries for a ServiceType across all active AcademicYears."""
    from finance.models import FeeSchedule
    from core.models import AcademicYear

    active_years = AcademicYear.objects.filter(is_active=True)
    created = []
    for year in active_years:
        fs, was_created = FeeSchedule.objects.get_or_create(
            academic_year=year,
            school_class=None,
            category=service_type.name,
            frequency=service_type.frequency,
            defaults={
                'amount': service_type.default_amount,
                'applicability': 'ASSIGNED_ONLY',
            }
        )
        if was_created:
            created.append(fs)
    return created


def auto_create_service_fee_schedules_for_academic_year(academic_year):
    """Create FeeSchedule entries for all active ServiceTypes when a new AcademicYear is created."""
    from finance.models import FeeSchedule
    from core.models import ServiceType

    active_services = ServiceType.objects.filter(active=True)
    created = []
    for svc in active_services:
        fs, was_created = FeeSchedule.objects.get_or_create(
            academic_year=academic_year,
            school_class=None,
            category=svc.name,
            frequency=svc.frequency,
            defaults={
                'amount': svc.default_amount,
                'applicability': 'ASSIGNED_ONLY',
            }
        )
        if was_created:
            created.append(fs)
    return created
