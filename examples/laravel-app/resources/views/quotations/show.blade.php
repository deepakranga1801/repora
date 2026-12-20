@extends('layouts.app')
@section('content')
<h1>Quotation {{ $quotation->id }}</h1>
<form method="POST" action="{{ route('quotations.accept', $quotation) }}">@csrf <button>Accept</button></form>
@endsection
