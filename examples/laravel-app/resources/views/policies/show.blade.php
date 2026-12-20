@extends('layouts.app')
@section('content')
<h1>Policy {{ $policy->number }}</h1>
{!! $policy->terms_html !!}
@endsection
