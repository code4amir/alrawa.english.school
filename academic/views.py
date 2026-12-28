from datetime import date, timedelta
from django.core.exceptions import ValidationError
from django.db.models import Q
from rest_framework import viewsets, status
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated, BasePermission, SAFE_METHODS
from rest_framework.exceptions import PermissionDenied, NotFound

from accounts.permissions import (
    require_permission, is_admin_or_superuser, is_academic_admin,
)
from core.models import SchoolSetting, SchoolClass
from parents.models import ParentStudentLink
from parents.services import notify_parents_of_class, notify_all_parents
from .models import RoutineTemplate, LessonPlan, Homework, Diary, ExamRoutine, Suggestion, LeaveReason
from .serializers import (
    RoutineTemplateSerializer, LessonPlanSerializer,
    HomeworkSerializer, DiarySerializer, ExamRoutineSerializer,
    PeriodSettingSerializer, SuggestionSerializer, LeaveReasonSerializer,
)


def get_teacher_profile(user):
    return getattr(user, 'teacher_profile', None)


def get_teacher_assigned_class_ids(teacher):
    from teachers.models import TeacherSubject, ClassTeacher
    subject_classes = TeacherSubject.objects.filter(teacher=teacher).values_list('school_class_id', flat=True)
    ct_classes = ClassTeacher.objects.filter(teacher=teacher).values_list('school_class_id', flat=True)
    return set(list(subject_classes) + list(ct_classes))


class IsTeacherOrAdminForWrite(BasePermission):
    """Allow reads for any authenticated user; writes need a teacher profile or admin."""

    def has_permission(self, request, view):
        if request.method in SAFE_METHODS:
            return True
        return is_admin_or_superuser(request.user) or get_teacher_profile(request.user) is not None


def _write_teacher_or_403(user):
    """Return the teacher profile that must own the write, or None for admin.

    Raises PermissionDenied (403) for anyone without a teacher profile who
    is not an admin.
    """
    if is_admin_or_superuser(user):
        return None
    teacher = get_teacher_profile(user)
    if teacher is None:
        raise PermissionDenied('Teacher profile required')
    return teacher


# ─── Period Settings ────────────────────────────────────────────────

@api_view(['GET', 'PUT'])
@permission_classes([IsAuthenticated])
def period_settings(request):
    if request.method == 'PUT':
        if not is_admin_or_superuser(request.user):
            return Response({'error': 'Admin only'}, status=status.HTTP_403_FORBIDDEN)

    setting, _ = SchoolSetting.objects.get_or_create(
        key='period_times',
        defaults={'value': '[]'},
    )

    if request.method == 'PUT':
        import json
        serializer = PeriodSettingSerializer(data=request.data, many=True)
        if serializer.is_valid():
            setting.value = json.dumps(serializer.data)
            setting.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    import json
    try:
        data = json.loads(setting.value) if setting.value else []
    except (json.JSONDecodeError, TypeError):
        data = []
    return Response(data)


# ─── Admin ViewSets ────────────────────────────────────────────────

class AdminRoutineTemplateViewSet(viewsets.ModelViewSet):
    serializer_class = RoutineTemplateSerializer
    filterset_fields = ['school_class', 'day', 'teacher']

    def get_queryset(self):
        qs = RoutineTemplate.objects.select_related('school_class', 'subject', 'teacher').all()
        if getattr(self.request.user, 'role', None) == 'parent':
            class_ids = get_parent_student_class_ids(self.request.user)
            return qs.filter(school_class_id__in=class_ids)
        return qs

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('academic:read')()]
        return [require_permission('academic:admin')()]

    @action(detail=False, methods=['post'])
    def publish(self, request):
        class_id = request.data.get('class_id')
        if class_id:
            try:
                cls = SchoolClass.objects.get(id=class_id)
                notify_parents_of_class(
                    class_id, 'routine_published',
                    'Weekly Class Plan Updated',
                    f'Tap to view the updated schedule and lesson topics for {cls.name}.',
                    url='/#/parent/routine',
                )
                return Response({'notified': f'Parents of {cls.name}'})
            except (SchoolClass.DoesNotExist, ValidationError):
                return Response({'error': 'Class not found'}, status=404)
        notify_all_parents(
            'Weekly Class Plan Updated',
            'Tap to view the updated class schedule and lesson topics.',
            url='/#/parent/routine',
            event_type='routine_published',
        )
        return Response({'notified': 'All parents'})


class AdminExamRoutineViewSet(viewsets.ModelViewSet):
    serializer_class = ExamRoutineSerializer
    filterset_fields = ['school_class', 'exam_name']

    def get_queryset(self):
        qs = ExamRoutine.objects.select_related('school_class', 'subject').all()
        if getattr(self.request.user, 'role', None) == 'parent':
            class_ids = get_parent_student_class_ids(self.request.user)
            return qs.filter(school_class_id__in=class_ids)
        return qs

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('academic:read')()]
        return [require_permission('academic:admin')()]


# ─── Teacher APIs ───────────────────────────────────────────────────

class TeacherRoutineViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]

    @action(detail=False, methods=['get'])
    def week(self, request):
        teacher = get_teacher_profile(request.user)
        if not teacher and not is_admin_or_superuser(request.user):
            return Response({'error': 'Teacher profile required'}, status=403)

        week_str = request.query_params.get('week')
        if week_str:
            try:
                wk_start = date.fromisoformat(week_str)
            except (ValueError, TypeError):
                return Response({'error': 'Invalid week date format, expected YYYY-MM-DD'}, status=400)
        else:
            today = date.today()
            wk_start = today - timedelta(days=today.weekday())

        wk_end = wk_start + timedelta(days=6)

        qs = RoutineTemplate.objects.select_related('school_class', 'subject', 'teacher').all()
        if not is_admin_or_superuser(request.user):
            class_ids = get_teacher_assigned_class_ids(teacher)
            qs = qs.filter(school_class_id__in=class_ids)

        routines = list(qs.order_by('day', 'period_number'))
        lesson_plans = LessonPlan.objects.filter(
            routine_template__in=[r.id for r in routines],
            week_start=wk_start,
        ).select_related('routine_template', 'routine_template__subject')
        lp_map = {lp.routine_template_id: lp for lp in lesson_plans}

        result = []
        for r in routines:
            item = RoutineTemplateSerializer(r).data
            lp = lp_map.get(r.id)
            item['lesson_plan'] = LessonPlanSerializer(lp).data if lp else None
            result.append(item)

        return Response({'week_start': str(wk_start), 'week_end': str(wk_end), 'periods': result})

    @action(detail=False, methods=['post'])
    def lesson_plan(self, request):
        teacher = get_teacher_profile(request.user)
        if not teacher and not is_admin_or_superuser(request.user):
            return Response({'error': 'Teacher profile required'}, status=403)

        routine_id = request.data.get('routine_template')
        week_start_str = request.data.get('week_start')

        if not routine_id or not week_start_str:
            return Response({'error': 'routine_template and week_start required'}, status=400)

        routine = RoutineTemplate.objects.filter(id=routine_id).first()
        if not routine:
            return Response({'error': 'Routine not found'}, status=404)

        if not is_admin_or_superuser(request.user):
            if routine.teacher != teacher:
                return Response({'error': 'Not your class'}, status=403)

        try:
            week_start = date.fromisoformat(week_start_str)
        except (ValueError, TypeError):
            return Response({'error': 'Invalid week_start date format, expected YYYY-MM-DD'}, status=400)
        # Partial update: only fields PRESENT in the request are written.
        # Defaulting absent fields to '' wiped a teacher's objectives/
        # activities whenever the routine grid re-saved just the topic.
        defaults = {
            field: request.data[field]
            for field in ('topic', 'learning_objectives', 'activities',
                          'materials', 'assessment', 'remarks', 'completed')
            if field in request.data
        }
        lp, created = LessonPlan.objects.update_or_create(
            routine_template=routine,
            week_start=week_start,
            defaults=defaults,
        )
        return Response(LessonPlanSerializer(lp).data, status=status.HTTP_201_CREATED if created else 200)


class TeacherHomeworkViewSet(viewsets.ModelViewSet):
    serializer_class = HomeworkSerializer
    permission_classes = [IsAuthenticated, IsTeacherOrAdminForWrite]

    def get_queryset(self):
        teacher = get_teacher_profile(self.request.user)
        if is_admin_or_superuser(self.request.user):
            qs = Homework.objects.select_related('school_class', 'subject', 'teacher').all()
        elif teacher:
            qs = Homework.objects.filter(teacher=teacher).select_related('school_class', 'subject', 'teacher')
        else:
            return Homework.objects.none()

        class_id = self.request.query_params.get('class_id')
        subject_id = self.request.query_params.get('subject_id')
        published = self.request.query_params.get('published')
        if class_id:
            qs = qs.filter(school_class_id=class_id)
        if subject_id:
            qs = qs.filter(subject_id=subject_id)
        if published is not None:
            qs = qs.filter(published=published.lower() == 'true')
        return qs.select_related('school_class', 'subject', 'teacher').order_by('-date', '-created_at')

    def perform_create(self, serializer):
        teacher = _write_teacher_or_403(self.request.user)
        if teacher is not None:
            obj = serializer.save(teacher=teacher)
        else:
            obj = serializer.save()
        if obj.published:
            notify_parents_of_class(
                obj.school_class_id, 'homework_published',
                f'New homework: {obj.subject.name}',
                f'{obj.topic} — Due: {obj.due_date}',
                url='/#/parent/homework',
            )

    def perform_update(self, serializer):
        was_published = bool(serializer.instance.published) if serializer.instance else False
        if is_academic_admin(self.request.user):
            obj = serializer.save()
        else:
            teacher = _write_teacher_or_403(self.request.user)
            if serializer.instance is not None and serializer.instance.teacher_id != teacher.id:
                raise PermissionDenied('You can only edit homework you created')
            # Never reassign ownership from the payload: the owner stays put.
            serializer.validated_data.pop('teacher', None)
            obj = serializer.save()
        if obj.published and not was_published:
            notify_parents_of_class(
                obj.school_class_id, 'homework_published',
                f'New homework: {obj.subject.name}',
                f'{obj.topic} — Due: {obj.due_date}',
                url='/#/parent/homework',
            )

    def perform_destroy(self, instance):
        if not is_academic_admin(self.request.user):
            teacher = _write_teacher_or_403(self.request.user)
            if instance.teacher_id != teacher.id:
                raise PermissionDenied('You can only delete homework you created')
        instance.delete()


class TeacherDiaryViewSet(viewsets.ModelViewSet):
    serializer_class = DiarySerializer
    permission_classes = [IsAuthenticated, IsTeacherOrAdminForWrite]

    def get_queryset(self):
        teacher = get_teacher_profile(self.request.user)
        if is_admin_or_superuser(self.request.user):
            qs = Diary.objects.select_related('school_class', 'subject', 'teacher').all()
        elif teacher:
            qs = Diary.objects.filter(teacher=teacher).select_related('school_class', 'subject', 'teacher')
        else:
            return Diary.objects.none()

        class_id = self.request.query_params.get('class_id')
        subject_id = self.request.query_params.get('subject_id')
        if class_id:
            qs = qs.filter(school_class_id=class_id)
        if subject_id:
            qs = qs.filter(subject_id=subject_id)
        return qs.select_related('school_class', 'subject', 'teacher').order_by('-date', '-created_at')

    def perform_create(self, serializer):
        teacher = _write_teacher_or_403(self.request.user)
        if teacher is not None:
            obj = serializer.save(teacher=teacher)
        else:
            obj = serializer.save()
        notify_parents_of_class(
            obj.school_class_id, 'diary_created',
            f'Diary entry: {obj.subject.name}',
            f'{obj.topic}',
            url='/#/parent/diary',
        )

    def perform_update(self, serializer):
        if is_academic_admin(self.request.user):
            serializer.save()
        else:
            teacher = _write_teacher_or_403(self.request.user)
            if serializer.instance is not None and serializer.instance.teacher_id != teacher.id:
                raise PermissionDenied('You can only edit diary entries you created')
            # Never reassign ownership from the payload: the owner stays put.
            serializer.validated_data.pop('teacher', None)
            serializer.save()

    def perform_destroy(self, instance):
        if not is_academic_admin(self.request.user):
            teacher = _write_teacher_or_403(self.request.user)
            if instance.teacher_id != teacher.id:
                raise PermissionDenied('You can only delete diary entries you created')
        instance.delete()


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def teacher_dashboard(request):
    teacher = get_teacher_profile(request.user)
    if not teacher and not is_admin_or_superuser(request.user):
        return Response({'error': 'Teacher profile required'}, status=403)

    today = date.today()
    wk_start = today - timedelta(days=today.weekday())
    wk_end = wk_start + timedelta(days=6)

    if is_admin_or_superuser(request.user):
        class_ids = None
    else:
        class_ids = get_teacher_assigned_class_ids(teacher)

    qs = RoutineTemplate.objects.filter(day__in=['sunday', 'monday', 'tuesday', 'wednesday', 'thursday'])
    if class_ids is not None:
        qs = qs.filter(school_class_id__in=class_ids)
    today_routines = qs.filter(day=today.strftime('%A').lower()).select_related('school_class', 'subject')
    today_schedule = [
        {'period': r.period_number, 'subject': r.subject.name, 'class': r.school_class.name}
        for r in today_routines
    ]

    if class_ids is not None:
        pending_attendance = 0
    else:
        pending_attendance = 0

    if class_ids is not None:
        pending_lp = LessonPlan.objects.filter(
            routine_template__teacher=teacher,
            week_start=wk_start,
            completed=False,
        ).count()
    else:
        pending_lp = 0

    return Response({
        'today_schedule': today_schedule,
        'pending_attendance': pending_attendance,
        'pending_lesson_plans': pending_lp,
        'week_start': str(wk_start),
        'week_end': str(wk_end),
    })


# ─── Parent APIs ────────────────────────────────────────────────────

def get_parent_student_class_ids(user):
    from parents.models import ParentStudentLink
    return ParentStudentLink.objects.filter(
        parent=user,
    ).values_list('student__school_class_id', flat=True).distinct()


def _apply_limit(request, qs, default=None, cap=50):
    """Opt-in ?limit= for preview lists. Absent/invalid -> default behavior."""
    raw = request.query_params.get('limit')
    if raw is None:
        return qs if default is None else qs[:default]
    try:
        n = max(1, min(int(raw), cap))
    except (ValueError, TypeError):
        return qs if default is None else qs[:default]
    return qs[:n]


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def parent_routine(request):
    class_ids = get_parent_student_class_ids(request.user)
    if not class_ids:
        return Response([])

    routines = RoutineTemplate.objects.filter(
        school_class_id__in=class_ids,
    ).select_related('school_class', 'subject', 'teacher').order_by('day', 'period_number')

    day = (request.query_params.get('day') or '').strip().lower()
    if day and day in dict(RoutineTemplate.DAY_CHOICES):
        routines = routines.filter(day=day)

    today = date.today()
    week_start = today - timedelta(days=today.weekday())
    lesson_plans = LessonPlan.objects.filter(
        routine_template__in=routines,
        week_start=week_start,
    ).select_related('routine_template')
    lp_map = {lp.routine_template_id: lp for lp in lesson_plans}

    data = RoutineTemplateSerializer(routines, many=True).data
    for item in data:
        lp = lp_map.get(item['id'])
        item['lesson_topic'] = lp.topic if lp else ''
        item['lesson_completed'] = lp.completed if lp else False

    return Response(data)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def parent_homework(request):
    class_ids = get_parent_student_class_ids(request.user)
    if not class_ids:
        return Response([])

    homeworks = Homework.objects.filter(
        school_class_id__in=class_ids,
        published=True,
    ).select_related('school_class', 'subject', 'teacher').order_by('-date', '-created_at')

    homeworks = _apply_limit(request, homeworks)
    return Response(HomeworkSerializer(homeworks, many=True).data)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def parent_diary(request):
    class_ids = get_parent_student_class_ids(request.user)
    if not class_ids:
        return Response([])

    diaries = Diary.objects.filter(
        school_class_id__in=class_ids,
    ).select_related('school_class', 'subject', 'teacher').order_by('-date', '-created_at')

    diaries = _apply_limit(request, diaries)
    return Response(DiarySerializer(diaries, many=True).data)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def parent_exam_routine(request):
    class_ids = get_parent_student_class_ids(request.user)
    if not class_ids:
        return Response([])

    exams = ExamRoutine.objects.filter(
        school_class_id__in=class_ids,
    ).select_related('school_class', 'subject').order_by('date', 'start_time')

    exams = _apply_limit(request, exams)
    return Response(ExamRoutineSerializer(exams, many=True).data)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def exam_routine_notes(request):
    setting = SchoolSetting.objects.filter(key='exam_routine_notes').first()
    return Response({'notes': setting.value if setting else ''})


# ─── Suggestions ──────────────────────────────────────────────────

class ParentSuggestionViewSet(viewsets.ModelViewSet):
    serializer_class = SuggestionSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        qs = Suggestion.objects.filter(parent=self.request.user).order_by('-created_at')
        return qs.select_related('school_class')

    def perform_create(self, serializer):
        school_class = serializer.validated_data.get('school_class')
        if school_class:
            child_classes = set(
                ParentStudentLink.objects.filter(
                    parent=self.request.user,
                    student__school_class_id=school_class.id,
                ).values_list('student__school_class_id', flat=True)
            )
            if school_class.id not in child_classes:
                from rest_framework.exceptions import ValidationError
                raise ValidationError({'school_class': "You can only send suggestions for your own children's classes."})
        serializer.save(parent=self.request.user)


class AdminSuggestionViewSet(viewsets.ModelViewSet):
    serializer_class = SuggestionSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        if is_admin_or_superuser(user):
            return Suggestion.objects.select_related('parent', 'school_class').all().order_by('-created_at')
        teacher_profile = getattr(user, 'teacher_profile', None)
        if teacher_profile:
            ct_class_ids = teacher_profile.class_teacher_of.values_list('school_class_id', flat=True)
            if ct_class_ids:
                return Suggestion.objects.filter(
                    school_class_id__in=ct_class_ids,
                ).select_related('parent', 'school_class').order_by('-created_at')
        return Suggestion.objects.none()

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('academic:read')()]
        return [require_permission('academic:admin')()]


# ─── Leave Reasons ────────────────────────────────────────────────

class ParentLeaveReasonViewSet(viewsets.ModelViewSet):
    serializer_class = LeaveReasonSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return LeaveReason.objects.filter(parent=self.request.user).select_related('student', 'student__school_class').order_by('-start_date')

    def _validate_linked_student(self, student):
        # Ensure the student belongs to the requesting parent links, else 404.
        if student is None:
            raise NotFound('Student not found')
        student_id = getattr(student, 'id', student)
        linked = ParentStudentLink.objects.filter(
            parent=self.request.user, student_id=student_id,
        ).exists()
        if not linked:
            raise NotFound('Student not found')

    def perform_create(self, serializer):
        self._validate_linked_student(serializer.validated_data.get('student'))
        serializer.save(parent=self.request.user)

    def perform_update(self, serializer):
        student = serializer.validated_data.get('student')
        if student is None and serializer.instance is not None:
            student = serializer.instance.student
        self._validate_linked_student(student)
        serializer.save(parent=self.request.user)


class TeacherLeaveReasonViewSet(viewsets.GenericViewSet):
    def get_permissions(self):
        if self.action == 'by_class':
            return [require_permission('academic:read')()]
        return [require_permission('academic:write')()]

    @action(detail=False, methods=['get'])
    def by_class(self, request):
        teacher = get_teacher_profile(request.user)
        if not teacher and not is_admin_or_superuser(request.user):
            return Response({'error': 'Teacher profile required'}, status=403)

        if is_admin_or_superuser(request.user):
            class_ids = SchoolClass.objects.values_list('id', flat=True)
            # Classless students match no class id; include them so they
            # group under 'Unassigned' instead of vanishing (500 before).
            class_filter = (
                Q(student__school_class_id__in=class_ids)
                | Q(student__school_class__isnull=True)
            )
        else:
            class_ids = get_teacher_assigned_class_ids(teacher)
            class_filter = Q(student__school_class_id__in=class_ids)

        leaves = LeaveReason.objects.filter(
            class_filter,
        ).select_related('student', 'student__school_class', 'parent').order_by('-start_date')

        grouped = {}
        for lr in leaves:
            school_class = getattr(getattr(lr, 'student', None), 'school_class', None)
            cls_name = school_class.name if school_class else 'Unassigned'
            if cls_name not in grouped:
                grouped[cls_name] = []
            grouped[cls_name].append(LeaveReasonSerializer(lr).data)

        return Response(grouped)
